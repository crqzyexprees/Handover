// Handlers return `Result<_, Response>` (axum's idiom); the large Err is fine.
#![allow(clippy::result_large_err)]

mod appearance;
mod auth;
mod docker;
mod governor;
mod handoff;
mod handoff_flow;
mod local_config;
mod model;
mod process_stats;
mod projects;
mod pty;
mod sandbox;
mod shell;
mod state;

use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;

use axum::extract::{Path, Query, State, WebSocketUpgrade};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use clap::Parser;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::RwLock;
use tracing::warn;
use tracing_subscriber::EnvFilter;

use crate::docker::DockerRuntime;
use crate::handoff_flow::{HandoffPlan, PromptSink};
use crate::model::{
    HandoffMethod, Instance, ProjectConfig, ResourceStats, SandboxMode, DEFAULT_MEM_LIMIT,
};
use crate::projects::{ProjectError, ProjectView, Projects};
use crate::pty::Terminals;
use crate::sandbox::{DockerSandbox, NativeSandbox, SandboxError, Sandboxes};
use crate::state::{RAM_EMERGENCY_THRESHOLD, RAM_SUSPEND_THRESHOLD};

fn init_tracing() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("warn"));
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(false)
        .compact()
        .init();
}

#[derive(Parser)]
#[command(name = "handover-backend")]
struct Cli {
    #[arg(long, default_value = "127.0.0.1")]
    host: String,
    #[arg(long, default_value_t = 8765)]
    port: u16,
    /// Exit after this many seconds with no busy Instance (running shell or
    /// container) and no requests.
    /// The desktop app sets it so a backend it leaves running (to keep
    /// shells alive across app restarts) doesn't outlive its usefulness.
    #[arg(long)]
    idle_exit_secs: Option<u64>,
}

/// Request activity, for `--idle-exit-secs`: when the last request ended,
/// and how many are still running (a container can take a while to start).
/// Times are on the monotonic clock (milliseconds since `start`), so a wall
/// clock jump (NTP, manual change) can't make the backend exit early or
/// never.
struct Activity {
    start: Instant,
    last_ms: AtomicU64,
    in_flight: AtomicU64,
}

impl Default for Activity {
    fn default() -> Self {
        Self {
            start: Instant::now(),
            last_ms: AtomicU64::new(0),
            in_flight: AtomicU64::new(0),
        }
    }
}

impl Activity {
    fn now_ms(&self) -> u64 {
        u64::try_from(self.start.elapsed().as_millis()).unwrap_or(u64::MAX)
    }
    fn touch(&self) {
        self.last_ms.store(self.now_ms(), Ordering::Relaxed);
    }
    /// Seconds with no request running; 0 while one is.
    fn idle_secs(&self) -> u64 {
        if self.in_flight.load(Ordering::SeqCst) > 0 {
            return 0;
        }
        self.now_ms()
            .saturating_sub(self.last_ms.load(Ordering::Relaxed))
            / 1000
    }
    /// Counts a request as running until the returned guard drops.
    fn begin(self: &Arc<Self>) -> RequestGuard {
        self.in_flight.fetch_add(1, Ordering::SeqCst);
        self.touch();
        RequestGuard(self.clone())
    }
}

struct RequestGuard(Arc<Activity>);

impl Drop for RequestGuard {
    fn drop(&mut self) {
        self.0.touch();
        self.0.in_flight.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Clone)]
struct ServerCtx {
    projects: Arc<Projects>,
    terminals: Arc<Terminals>,
    activity: Arc<Activity>,
    /// Notified to stop the server (see `/api/shutdown`).
    shutdown: Arc<tokio::sync::Notify>,
}

fn api_err(status: StatusCode, detail: impl Into<String>) -> Response {
    (status, Json(json!({ "detail": detail.into() }))).into_response()
}

fn sandbox_err(e: SandboxError) -> Response {
    let status = match e {
        SandboxError::Unavailable(_) => StatusCode::SERVICE_UNAVAILABLE,
        SandboxError::Failed(_) => StatusCode::INTERNAL_SERVER_ERROR,
    };
    api_err(status, e.to_string())
}

fn project_err(e: ProjectError) -> Response {
    match e {
        ProjectError::ProjectNotFound | ProjectError::InstanceNotFound => {
            api_err(StatusCode::NOT_FOUND, e.to_string())
        }
        ProjectError::Sandbox(e) => sandbox_err(e),
        ProjectError::InvalidSettings(message) => {
            api_err(StatusCode::UNPROCESSABLE_ENTITY, message)
        }
        ProjectError::Storage(_) => api_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

fn validate_project_path(path: &str) -> Result<String, Response> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(api_err(StatusCode::BAD_REQUEST, "Project path is required"));
    }

    let canonical = std::fs::canonicalize(trimmed).map_err(|e| {
        api_err(
            StatusCode::BAD_REQUEST,
            format!("Project path does not exist or is not readable: {e}"),
        )
    })?;

    if !canonical.is_dir() {
        return Err(api_err(
            StatusCode::BAD_REQUEST,
            "Project path must be a directory",
        ));
    }

    canonical
        .to_str()
        .map(String::from)
        .ok_or_else(|| api_err(StatusCode::BAD_REQUEST, "Project path is not valid UTF-8"))
}

/// Parses one of an enum's wire names, e.g. `"native"`, into the enum.
fn parse_choice<T: DeserializeOwned>(field: &str, value: &str) -> Result<T, Response> {
    serde_json::from_value(Value::String(value.into()))
        .map_err(|e| api_err(StatusCode::BAD_REQUEST, format!("{field}: {e}")))
}

fn parse_choice_or_default<T: DeserializeOwned + Default>(
    field: &str,
    value: Option<&str>,
) -> Result<T, Response> {
    value.map_or_else(|| Ok(T::default()), |v| parse_choice(field, v))
}

#[derive(Deserialize)]
struct ProjectCreate {
    path: String,
    sandbox_mode: Option<String>,
}

#[derive(Deserialize)]
struct ProjectConfigBody {
    project_name: Option<String>,
    sandbox_mode: Option<String>,
    mem_limit: Option<String>,
    handoff_method: Option<String>,
    handoff_template: Option<String>,
    custom_env_vars: Option<BTreeMap<String, String>>,
}

/// Everything else (memory limit, env vars, default mode) comes from the
/// Project's effective config, so `.handover/config.yml` edits apply.
#[derive(Deserialize)]
struct InstanceStart {
    project_id: String,
    /// An explicit choice (the Native / Docker button) over the config's mode.
    sandbox_mode: Option<String>,
}

#[derive(Deserialize)]
struct HandoffRequest {
    from_instance_id: String,
    to_instance_id: String,
    project_id: String,
    method: String,
    task_description: String,
}

async fn root() -> Json<Value> {
    Json(json!({
        "status": "ok",
        "service": "handover-backend",
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

/// Authenticated liveness check; the desktop app polls it as a heartbeat.
async fn ping(State(ctx): State<ServerCtx>) -> Json<Value> {
    Json(json!({
        "status": "ok",
        "version": env!("CARGO_PKG_VERSION"),
        "shells": ctx.terminals.running().await,
        // Instances that stopping the backend would lose; 0 means idle.
        "busy": ctx.projects.busy_instances().await,
    }))
}

#[derive(Deserialize)]
struct ShutdownBody {
    #[serde(default = "default_true")]
    only_if_idle: bool,
}

fn default_true() -> bool {
    true
}

/// Stops the backend; with `only_if_idle`, only when no Instance is busy
/// (see `Projects::busy_instances`). The desktop app calls this on quit,
/// so running shells and containers survive the quit.
async fn shutdown(State(ctx): State<ServerCtx>, Json(body): Json<ShutdownBody>) -> Json<Value> {
    let busy = ctx.projects.busy_instances().await;
    if body.only_if_idle && busy > 0 {
        return Json(json!({ "stopping": false, "busy": busy }));
    }
    let signal = ctx.shutdown.clone();
    tokio::spawn(async move {
        // Let this response reach the caller first.
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        signal.notify_one();
    });
    Json(json!({ "stopping": true, "busy": busy }))
}

async fn track_activity(
    State(activity): State<Arc<Activity>>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    if req.uri().path() == "/" {
        return next.run(req).await;
    }
    let _running = activity.begin();
    next.run(req).await
}

async fn docker_health(State(ctx): State<ServerCtx>) -> Json<Value> {
    match ctx.projects.sandbox_health(SandboxMode::Docker).await {
        Ok(()) => Json(json!({ "status": "ok" })),
        Err(_) => Json(json!({
            "status": "error",
            "message": "Docker is not running or not installed."
        })),
    }
}

/// The user's Terminal Preferences, plus which shells are installed here
/// (Docker Instances always have both).
async fn get_terminal_preferences(State(ctx): State<ServerCtx>) -> Json<Value> {
    let prefs = ctx.projects.terminal_preferences().await;
    let native_shells: Vec<&str> = [shell::Shell::Bash, shell::Shell::Zsh]
        .into_iter()
        .filter(|s| s.find_on_host().is_some())
        .map(shell::Shell::name)
        .collect();
    Json(json!({
        "shell": prefs.shell,
        "shell_chosen": prefs.shell_chosen,
        "docker_shell_config": prefs.docker_shell_config,
        "native_shells": native_shells,
    }))
}

async fn get_appearance(State(ctx): State<ServerCtx>) -> Json<appearance::Appearance> {
    Json(ctx.projects.appearance().await)
}

/// Replaces the whole Appearance (the chosen Theme and imported Themes).
async fn put_appearance(
    State(ctx): State<ServerCtx>,
    Json(next): Json<appearance::Appearance>,
) -> Result<Json<appearance::Appearance>, Response> {
    next.validate()
        .map_err(|message| api_err(StatusCode::UNPROCESSABLE_ENTITY, message))?;
    ctx.projects.set_appearance(next).await;
    Ok(get_appearance(State(ctx)).await)
}

async fn put_terminal_preferences(
    State(ctx): State<ServerCtx>,
    Json(update): Json<shell::PreferencesUpdate>,
) -> Json<Value> {
    ctx.projects.update_terminal_preferences(update).await;
    get_terminal_preferences(State(ctx)).await
}

/// Projects with their effective config and open instances, so a reopened
/// window can re-attach to terminals whose shells kept running.
async fn list_projects(State(ctx): State<ServerCtx>) -> Json<Vec<ProjectView>> {
    Json(ctx.projects.list().await)
}

async fn create_project(
    State(ctx): State<ServerCtx>,
    Json(body): Json<ProjectCreate>,
) -> Result<Json<ProjectView>, Response> {
    let sandbox_mode: SandboxMode =
        parse_choice_or_default("sandbox_mode", body.sandbox_mode.as_deref())?;
    let path = validate_project_path(&body.path)?;
    let view = ctx
        .projects
        .create(path, sandbox_mode)
        .await
        .map_err(project_err)?;
    Ok(Json(view))
}

#[derive(Deserialize)]
struct FolderQuery {
    path: String,
}

/// Project Settings a folder already carries (before it is added), so the
/// add dialog can preselect its Default Sandbox Mode.
async fn folder_settings(Query(q): Query<FolderQuery>) -> Result<Json<Value>, Response> {
    let path = validate_project_path(&q.path)?;
    let existing = local_config::read_local_config(&path).await.ok().flatten();
    Ok(Json(json!({
        "has_settings": existing.is_some(),
        "sandbox_mode": existing.and_then(|c| c.sandbox_mode),
    })))
}

async fn get_project_config(
    State(ctx): State<ServerCtx>,
    Path(project_id): Path<String>,
) -> Result<Json<ProjectConfig>, Response> {
    let config = ctx
        .projects
        .effective_config(&project_id)
        .await
        .map_err(project_err)?;
    Ok(Json(config))
}

async fn save_project_config(
    State(ctx): State<ServerCtx>,
    Path(project_id): Path<String>,
    Json(body): Json<ProjectConfigBody>,
) -> Result<Json<ProjectConfig>, Response> {
    let config = ProjectConfig {
        project_name: body.project_name.unwrap_or_default().trim().to_string(),
        sandbox_mode: parse_choice_or_default("sandbox_mode", body.sandbox_mode.as_deref())?,
        mem_limit: body
            .mem_limit
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_MEM_LIMIT.into()),
        handoff_method: parse_choice_or_default("handoff_method", body.handoff_method.as_deref())?,
        handoff_template: parse_choice_or_default(
            "handoff_template",
            body.handoff_template.as_deref(),
        )?,
        custom_env_vars: body.custom_env_vars.unwrap_or_default(),
    };
    let saved = ctx
        .projects
        .configure(&project_id, config)
        .await
        .map_err(project_err)?;
    Ok(Json(saved))
}

async fn activate_project(
    State(ctx): State<ServerCtx>,
    Path(project_id): Path<String>,
) -> Result<Json<Value>, Response> {
    ctx.projects
        .activate(&project_id)
        .await
        .map_err(project_err)?;
    Ok(Json(json!({ "status": "ok" })))
}

async fn resume_project(
    State(ctx): State<ServerCtx>,
    Path(project_id): Path<String>,
) -> Result<Json<Value>, Response> {
    ctx.projects
        .resume(&project_id)
        .await
        .map_err(project_err)?;
    Ok(Json(json!({ "status": "ok", "state": "active" })))
}

async fn unload_project(
    State(ctx): State<ServerCtx>,
    Path(project_id): Path<String>,
) -> Json<Value> {
    let message = if ctx.projects.unload(&project_id).await {
        "Project unloaded"
    } else {
        "Already unloaded"
    };
    Json(json!({ "status": "ok", "message": message }))
}

async fn start_instance(
    State(ctx): State<ServerCtx>,
    Json(body): Json<InstanceStart>,
) -> Result<Json<Instance>, Response> {
    let mode = body
        .sandbox_mode
        .as_deref()
        .map(|m| parse_choice::<SandboxMode>("sandbox_mode", m))
        .transpose()?;
    let instance = ctx
        .projects
        .open_instance(&body.project_id, mode)
        .await
        .map_err(project_err)?;
    Ok(Json(instance))
}

async fn delete_instance(
    State(ctx): State<ServerCtx>,
    Path(instance_id): Path<String>,
) -> Json<Value> {
    ctx.projects.close_instance(&instance_id).await;
    Json(json!({ "status": "ok" }))
}

async fn instance_stats(
    State(ctx): State<ServerCtx>,
    Path(instance_id): Path<String>,
) -> Result<Json<ResourceStats>, Response> {
    let stats = ctx
        .projects
        .instance_stats(&instance_id)
        .await
        .map_err(project_err)?;
    Ok(Json(stats))
}

async fn focus_instance(
    State(ctx): State<ServerCtx>,
    Path(instance_id): Path<String>,
) -> Result<Json<Value>, Response> {
    ctx.projects
        .instance(&instance_id)
        .await
        .map_err(project_err)?;
    Ok(Json(json!({ "status": "ok" })))
}

/// Delivers handoff prompts to instances' running shells.
struct ShellPrompts<'a>(&'a Terminals);

impl PromptSink for ShellPrompts<'_> {
    async fn send_prompt(&self, instance_id: &str, prompt: &str) -> bool {
        self.0.type_prompt(instance_id, prompt).await
    }
}

async fn execute_handoff(
    State(ctx): State<ServerCtx>,
    Json(body): Json<HandoffRequest>,
) -> Result<Response, Response> {
    let method: HandoffMethod = parse_choice("method", &body.method)?;
    let project = ctx
        .projects
        .project(&body.project_id)
        .await
        .map_err(project_err)?;
    for (field, id) in [
        ("from_instance", &body.from_instance_id),
        ("to_instance", &body.to_instance_id),
    ] {
        let instance = ctx
            .projects
            .instance(id)
            .await
            .map_err(|_| api_err(StatusCode::NOT_FOUND, format!("{field} not found")))?;
        if instance.project_id != project.id {
            return Err(api_err(
                StatusCode::BAD_REQUEST,
                format!("{field} does not belong to project_id"),
            ));
        }
    }
    ctx.projects
        .ensure_active(&project.id)
        .await
        .map_err(project_err)?;
    let template = match method {
        HandoffMethod::Summary => {
            ctx.projects
                .effective_config(&project.id)
                .await
                .map_err(project_err)?
                .handoff_template
        }
        HandoffMethod::Git => Default::default(),
    };

    let plan = HandoffPlan {
        project_path: &project.path,
        from_instance_id: &body.from_instance_id,
        to_instance_id: &body.to_instance_id,
        method,
        template,
        task: &body.task_description,
        summary_wait: handoff::HANDOFF_FILE_WAIT_TIMEOUT,
    };
    // Every outcome, success or failure, has the same shape:
    // { status: "ok" | "error", kind, message }.
    let (status, body) = match handoff_flow::run(plan, &ShellPrompts(&ctx.terminals)).await {
        Ok(outcome) => (
            StatusCode::OK,
            json!({ "status": "ok", "kind": outcome.kind(), "message": outcome.message() }),
        ),
        Err(f) => (
            if f.is_internal() {
                StatusCode::INTERNAL_SERVER_ERROR
            } else {
                StatusCode::BAD_REQUEST
            },
            json!({ "status": "error", "kind": f.kind(), "message": f.message() }),
        ),
    };
    Ok((status, Json(body)).into_response())
}

async fn project_path_for(ctx: &ServerCtx, project_id: &str) -> Result<String, Response> {
    Ok(ctx
        .projects
        .project(project_id)
        .await
        .map_err(project_err)?
        .path)
}

async fn list_project_handoffs(
    State(ctx): State<ServerCtx>,
    Path(project_id): Path<String>,
) -> Result<Json<Value>, Response> {
    let path = project_path_for(&ctx, &project_id).await?;
    let files = handoff::list_handoff_files(&path)
        .await
        .map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(json!({ "files": files })))
}

async fn export_project_handoffs(
    State(ctx): State<ServerCtx>,
    Path(project_id): Path<String>,
) -> Result<impl IntoResponse, Response> {
    let path = project_path_for(&ctx, &project_id).await?;
    let markdown = handoff::export_handoff_log(&path)
        .await
        .map_err(|e| api_err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok((
        [(
            axum::http::header::CONTENT_TYPE,
            "text/markdown; charset=utf-8",
        )],
        markdown,
    ))
}

async fn get_project_handoff_file(
    State(ctx): State<ServerCtx>,
    Path((project_id, filename)): Path<(String, String)>,
) -> Result<Json<Value>, Response> {
    if !handoff::is_valid_handoff_filename(&filename) {
        return Err(api_err(StatusCode::BAD_REQUEST, "Invalid handoff filename"));
    }
    let path = project_path_for(&ctx, &project_id).await?;
    let content = handoff::read_handoff_file(&path, &filename)
        .await
        .map_err(|e| api_err(StatusCode::NOT_FOUND, e.to_string()))?;
    Ok(Json(json!({ "filename": filename, "content": content })))
}

#[derive(Deserialize)]
struct DiffQuery {
    from: String,
    to: String,
}

async fn diff_project_handoffs(
    State(ctx): State<ServerCtx>,
    Path(project_id): Path<String>,
    Query(q): Query<DiffQuery>,
) -> Result<Json<Value>, Response> {
    let path = project_path_for(&ctx, &project_id).await?;
    let diff = handoff::diff_handoff_files(&path, &q.from, &q.to)
        .await
        .map_err(|e| api_err(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(json!({ "from": q.from, "to": q.to, "diff": diff })))
}

async fn project_git_diff(
    State(ctx): State<ServerCtx>,
    Path(project_id): Path<String>,
    Query(q): Query<DiffQuery>,
) -> Result<Json<Value>, Response> {
    let path = project_path_for(&ctx, &project_id).await?;
    let diff = handoff::git_diff_range(&path, &q.from, &q.to)
        .await
        .map_err(|e| api_err(StatusCode::BAD_REQUEST, e.to_string()))?;
    Ok(Json(json!({ "from": q.from, "to": q.to, "diff": diff })))
}

#[derive(Deserialize)]
struct BroadcastBody {
    prompt: String,
}

async fn broadcast_prompt(
    State(ctx): State<ServerCtx>,
    Path(project_id): Path<String>,
    Json(body): Json<BroadcastBody>,
) -> Result<Json<Value>, Response> {
    let prompt = body.prompt.trim();
    if prompt.is_empty() {
        return Err(api_err(StatusCode::BAD_REQUEST, "prompt is required"));
    }
    // A paused container would swallow the keystrokes.
    ctx.projects
        .ensure_active(&project_id)
        .await
        .map_err(project_err)?;

    let instances = ctx.projects.instances_of(&project_id).await;
    let mut sent = 0u32;
    for instance in &instances {
        if ctx.terminals.type_prompt(&instance.id, prompt).await {
            sent += 1;
        }
    }
    Ok(Json(
        json!({ "status": "ok", "sent": sent, "total": instances.len() }),
    ))
}

fn host_memory_mb() -> (f64, f64) {
    use sysinfo::{MemoryRefreshKind, RefreshKind, System};
    match System::new_with_specifics(
        RefreshKind::nothing().with_memory(MemoryRefreshKind::everything()),
    ) {
        Ok(mut sys) => {
            sys.refresh_memory();
            (
                sys.total_memory() as f64 / (1024.0 * 1024.0),
                sys.used_memory() as f64 / (1024.0 * 1024.0),
            )
        }
        Err(e) => {
            warn!("failed to read host memory: {e}");
            (0.0, 0.0)
        }
    }
}

async fn project_resources(
    State(ctx): State<ServerCtx>,
    Path(project_id): Path<String>,
) -> Result<Json<Value>, Response> {
    let project = ctx
        .projects
        .project(&project_id)
        .await
        .map_err(project_err)?;
    let (total_mb, used_mb) = tokio::task::spawn_blocking(host_memory_mb)
        .await
        .unwrap_or((0.0, 0.0));
    let ram_percent = if total_mb > 0.0 {
        used_mb / total_mb * 100.0
    } else {
        0.0
    };

    let rows: Vec<Value> = ctx
        .projects
        .resources(&project_id)
        .await
        .map_err(project_err)?
        .into_iter()
        .enumerate()
        .map(|(index, r)| {
            json!({
                "instance_id": r.instance.id,
                "label": format!("Terminal {}", index + 1),
                "sandbox_mode": r.instance.sandbox_mode,
                // True while the shell is running, attached window or not.
                "connected": r.shell_running,
                "stats": r.stats,
            })
        })
        .collect();

    Ok(Json(json!({
        "system": {
            "ram_used_mb": used_mb,
            "ram_total_mb": total_mb,
            "ram_percent": ram_percent,
            "suspend_threshold_percent": RAM_SUSPEND_THRESHOLD,
            "emergency_threshold_percent": RAM_EMERGENCY_THRESHOLD,
        },
        "project": {
            "state": project.state,
            "instance_count": rows.len(),
        },
        "instances": rows,
    })))
}

async fn ws_pty(
    ws: WebSocketUpgrade,
    Path(instance_id): Path<String>,
    Query(params): Query<pty::AttachParams>,
    State(ctx): State<ServerCtx>,
) -> Result<impl IntoResponse, StatusCode> {
    if ctx.projects.instance(&instance_id).await.is_err() {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(ws.on_upgrade(move |socket| {
        let projects = ctx.projects.clone();
        let id = instance_id.clone();
        pty::handle_pty_socket(
            socket,
            instance_id,
            params,
            ctx.terminals,
            move || async move { projects.shell_command(&id).await },
        )
    }))
}

fn app(ctx: ServerCtx, token: auth::AuthToken) -> Router {
    Router::new()
        .route("/", get(root))
        .route("/api/ping", get(ping))
        .route("/api/shutdown", post(shutdown))
        .route("/api/health/docker", get(docker_health))
        .route(
            "/api/terminal-preferences",
            get(get_terminal_preferences).put(put_terminal_preferences),
        )
        .route("/api/appearance", get(get_appearance).put(put_appearance))
        .route("/api/projects", get(list_projects).post(create_project))
        .route("/api/folders/settings", get(folder_settings))
        .route(
            "/api/projects/{project_id}/config",
            get(get_project_config).put(save_project_config),
        )
        .route(
            "/api/projects/{project_id}/activate",
            post(activate_project),
        )
        .route("/api/projects/{project_id}/resume", post(resume_project))
        .route("/api/projects/{project_id}/unload", post(unload_project))
        .route("/api/instances/start", post(start_instance))
        .route("/api/instances/{instance_id}", delete(delete_instance))
        .route("/api/instances/{instance_id}/stats", get(instance_stats))
        .route("/api/instances/{instance_id}/focus", post(focus_instance))
        .route("/api/handoff", post(execute_handoff))
        .route(
            "/api/projects/{project_id}/handoffs/diff",
            get(diff_project_handoffs),
        )
        .route(
            "/api/projects/{project_id}/handoffs/export",
            get(export_project_handoffs),
        )
        .route(
            "/api/projects/{project_id}/handoffs/{filename}",
            get(get_project_handoff_file),
        )
        .route(
            "/api/projects/{project_id}/handoffs",
            get(list_project_handoffs),
        )
        .route("/api/projects/{project_id}/git-diff", get(project_git_diff))
        .route(
            "/api/projects/{project_id}/resources",
            get(project_resources),
        )
        .route(
            "/api/projects/{project_id}/broadcast",
            post(broadcast_prompt),
        )
        .route("/ws/pty/{instance_id}", get(ws_pty))
        .with_state(ctx.clone())
        .layer(axum::middleware::from_fn_with_state(
            ctx.activity,
            track_activity,
        ))
        .layer(axum::middleware::from_fn_with_state(
            token,
            auth::require_token,
        ))
        .layer(auth::cors_layer())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    init_tracing();
    let cli = Cli::parse();

    let docker_slot: Arc<RwLock<Option<Arc<DockerRuntime>>>> = Arc::new(RwLock::new(None));

    match DockerRuntime::new() {
        Ok(runtime) => {
            let arc = Arc::new(runtime);
            let removed = arc.cleanup_orphans().await;
            tracing::debug!("[startup] removed {removed} orphaned sandbox container(s)");
            let removed_nss = arc.cleanup_nss_temp_dirs().await;
            tracing::debug!("[startup] removed {removed_nss} stale nss temp dir(s)");
            *docker_slot.write().await = Some(arc);
        }
        Err(e) => {
            tracing::debug!("[startup] Docker unavailable; skipping container cleanup: {e}");
        }
    }
    let sandboxes = Sandboxes::new(
        Arc::new(NativeSandbox),
        Arc::new(DockerSandbox::new(docker_slot.clone())),
    );
    let terminals = Terminals::new();
    let projects = Projects::load(state::default_path(), sandboxes, terminals.clone()).await;
    governor::spawn_governor(projects.clone());

    let ctx = ServerCtx {
        projects,
        terminals,
        activity: Arc::new(Activity::default()),
        shutdown: Arc::new(tokio::sync::Notify::new()),
    };
    ctx.activity.touch();
    if let Some(idle) = cli.idle_exit_secs {
        spawn_idle_watchdog(&ctx, idle);
    }

    // Per-launch secret from the desktop shell (env, not argv, so other
    // local users can't read it from the process list).
    let token = match std::env::var("HANDOVER_TOKEN") {
        Ok(t) if !t.trim().is_empty() => auth::AuthToken(t.trim().into()),
        _ => {
            let t = auth::AuthToken::generate();
            // Standalone/dev runs: print it so a browser dev session can use
            // http://127.0.0.1:5173/?port=<port>&token=<token>
            println!("handover-backend token: {}", t.0);
            t
        }
    };

    let app = app(ctx.clone(), token);

    let addr: SocketAddr = format!("{}:{}", cli.host, cli.port).parse()?;
    tracing::debug!("handover-backend listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    tokio::select! {
        served = std::future::IntoFuture::into_future(axum::serve(listener, app)) => served?,
        () = stop_requested(&ctx.shutdown) => {}
    }
    // Nothing is left running behind a backend that is gone.
    ctx.projects.shutdown_all().await;
    Ok(())
}

async fn stop_requested(shutdown: &tokio::sync::Notify) {
    #[cfg(unix)]
    let term = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! {
        () = shutdown.notified() => {}
        _ = tokio::signal::ctrl_c() => {}
        () = term => {}
    }
}

fn spawn_idle_watchdog(ctx: &ServerCtx, idle_secs: u64) {
    let projects = ctx.projects.clone();
    let activity = ctx.activity.clone();
    let shutdown = ctx.shutdown.clone();
    tokio::spawn(async move {
        let check_every = std::time::Duration::from_secs(idle_secs.clamp(1, 30));
        loop {
            tokio::time::sleep(check_every).await;
            if activity.idle_secs() >= idle_secs && projects.busy_instances().await == 0 {
                tracing::info!("nothing busy and no requests for {idle_secs}s; exiting");
                shutdown.notify_one();
                return;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox::fake::FakeSandbox;
    use axum::body::Body;
    use axum::http::Request;
    use std::path::PathBuf;
    use tower::ServiceExt;

    const TOKEN: &str = "test-token";

    struct Harness {
        _dir: tempfile::TempDir,
        project_dir: PathBuf,
        ctx: ServerCtx,
        docker: Arc<FakeSandbox>,
    }

    async fn harness(docker: FakeSandbox) -> Harness {
        let dir = tempfile::tempdir().unwrap();
        let project_dir = dir.path().join("proj");
        std::fs::create_dir(&project_dir).unwrap();
        let docker = Arc::new(docker);
        let sandboxes = Sandboxes::new(Arc::new(NativeSandbox), docker.clone());
        let terminals = Terminals::new();
        let projects =
            Projects::load(dir.path().join("state.json"), sandboxes, terminals.clone()).await;
        let ctx = ServerCtx {
            projects,
            terminals,
            activity: Arc::new(Activity::default()),
            shutdown: Arc::new(tokio::sync::Notify::new()),
        };
        Harness {
            _dir: dir,
            project_dir,
            ctx,
            docker,
        }
    }

    impl Harness {
        async fn call(&self, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
            let req = Request::builder()
                .method(method)
                .uri(uri)
                .header("content-type", "application/json")
                .header("x-handover-token", TOKEN)
                .body(Body::from(body.to_string()))
                .unwrap();
            let res = app(self.ctx.clone(), auth::AuthToken(TOKEN.into()))
                .oneshot(req)
                .await
                .unwrap();
            let status = res.status();
            let bytes = axum::body::to_bytes(res.into_body(), usize::MAX)
                .await
                .unwrap();
            (
                status,
                serde_json::from_slice(&bytes).unwrap_or(Value::Null),
            )
        }

        async fn create_project(&self) -> String {
            let (status, p) = self
                .call(
                    "POST",
                    "/api/projects",
                    json!({ "path": self.project_dir, "sandbox_mode": "docker" }),
                )
                .await;
            assert_eq!(status, StatusCode::OK, "{p}");
            p["id"].as_str().unwrap().to_string()
        }
    }

    #[tokio::test]
    async fn a_broken_settings_file_blocks_with_a_plain_message() {
        let h = harness(FakeSandbox::default()).await;
        let pid = h.create_project().await;
        std::fs::write(
            h.project_dir.join(".handover/config.yml"),
            "sandbox_mode: native\nmem_limit: [oops\n",
        )
        .unwrap();

        let (status, body) = h
            .call("POST", "/api/instances/start", json!({ "project_id": pid }))
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        let detail = body["detail"].as_str().unwrap();
        assert!(
            detail.starts_with(
                "This project's settings file .handover/config.yml has a mistake at line"
            ),
            "{detail}"
        );

        let (status, _) = h
            .call("GET", &format!("/api/projects/{pid}/config"), Value::Null)
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

        // The list keeps the project, flagged.
        let (_, list) = h.call("GET", "/api/projects", Value::Null).await;
        assert_eq!(list[0]["settings_error"].as_str(), Some(detail));

        // Saving Project Settings rewrites the file and clears the error.
        let (status, _) = h
            .call(
                "PUT",
                &format!("/api/projects/{pid}/config"),
                json!({ "project_name": "Fixed", "sandbox_mode": "native" }),
            )
            .await;
        assert_eq!(status, StatusCode::OK);
        let (_, list) = h.call("GET", "/api/projects", Value::Null).await;
        assert!(list[0].get("settings_error").is_none());
    }

    #[tokio::test]
    async fn app_settings_change_only_through_terminal_preferences() {
        let h = harness(FakeSandbox::default()).await;
        let (status, _) = h
            .call(
                "PUT",
                "/api/config",
                json!({ "terminal": { "shell": "fish" } }),
            )
            .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn appearance_saves_a_theme_and_refuses_a_broken_one() {
        let h = harness(FakeSandbox::default()).await;
        let (_, a) = h.call("GET", "/api/appearance", Value::Null).await;
        assert_eq!(a, json!({ "imported_themes": [] }), "the default theme");
        let saved = json!({ "theme": "imported:mine", "imported_themes": [
            { "id": "imported:mine", "name": "Mine",
              "colors": { "background": "#000000", "foreground": "#dddddd" } }
        ]});
        let (status, a) = h.call("PUT", "/api/appearance", saved.clone()).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(a, saved);
        let (status, _) = h
            .call(
                "PUT",
                "/api/appearance",
                json!({ "imported_themes": [{ "id": "x", "name": "X", "colors": {} }] }),
            )
            .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        let (_, a) = h.call("GET", "/api/appearance", Value::Null).await;
        assert_eq!(a, saved, "a refused save changes nothing");
    }

    #[tokio::test]
    async fn new_instances_follow_terminal_preferences() {
        let h = harness(FakeSandbox {
            container: Some("c1".into()),
            ..Default::default()
        })
        .await;
        let pid = h.create_project().await;
        let (_, prefs) = h
            .call("GET", "/api/terminal-preferences", Value::Null)
            .await;
        assert_eq!(
            prefs["docker_shell_config"], false,
            "own config is off by default"
        );
        assert_eq!(prefs["shell_chosen"], false, "the login shell until a pick");
        let (_, prefs) = h
            .call(
                "PUT",
                "/api/terminal-preferences",
                json!({ "docker_shell_config": false }),
            )
            .await;
        assert_eq!(
            prefs["shell_chosen"], false,
            "saving other choices is no pick"
        );
        assert!(prefs["native_shells"]
            .as_array()
            .unwrap()
            .contains(&json!("bash")));

        let (status, prefs) = h
            .call(
                "PUT",
                "/api/terminal-preferences",
                json!({ "shell": "zsh", "docker_shell_config": true }),
            )
            .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(prefs["shell"], "zsh");
        let (_, inst) = h
            .call("POST", "/api/instances/start", json!({ "project_id": pid }))
            .await;
        assert_eq!(inst["shell"], "zsh");
        assert_eq!(inst["own_shell_config"], true);

        h.call(
            "PUT",
            "/api/terminal-preferences",
            json!({ "shell": "bash", "docker_shell_config": false }),
        )
        .await;
        let (_, list) = h.call("GET", "/api/projects", Value::Null).await;
        assert_eq!(
            list[0]["instances"][0]["shell"], "zsh",
            "open terminals keep theirs"
        );
        let (_, inst) = h
            .call("POST", "/api/instances/start", json!({ "project_id": pid }))
            .await;
        assert_eq!(inst["shell"], "bash");
        assert!(inst.get("own_shell_config").is_none());
    }

    #[tokio::test]
    async fn folder_settings_report_an_existing_default_mode() {
        let h = harness(FakeSandbox::default()).await;
        let uri = |p: &PathBuf| {
            format!(
                "/api/folders/settings?path={}",
                p.to_str().unwrap().replace('/', "%2F")
            )
        };
        let (status, none) = h.call("GET", &uri(&h.project_dir), Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(none, json!({ "has_settings": false, "sandbox_mode": null }));

        std::fs::create_dir_all(h.project_dir.join(".handover")).unwrap();
        std::fs::write(
            h.project_dir.join(".handover/config.yml"),
            "sandbox_mode: native\n",
        )
        .unwrap();
        let (_, some) = h.call("GET", &uri(&h.project_dir), Value::Null).await;
        assert_eq!(
            some,
            json!({ "has_settings": true, "sandbox_mode": "native" })
        );
    }

    #[tokio::test]
    async fn docker_instance_is_provisioned_and_torn_down_through_the_sandbox() {
        let h = harness(FakeSandbox {
            container: Some("c1".into()),
            ..Default::default()
        })
        .await;
        let pid = h.create_project().await;
        let (status, inst) = h
            .call(
                "POST",
                "/api/instances/start",
                json!({ "project_id": pid, "sandbox_mode": "docker" }),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{inst}");
        assert_eq!(inst["container_id"], "c1");
        assert_eq!(inst["mem_limit"], "2g");
        let iid = inst["id"].as_str().unwrap();

        let (_, stats) = h
            .call("GET", &format!("/api/instances/{iid}/stats"), Value::Null)
            .await;
        assert_eq!(stats["cpu_percent"], 3.0);

        h.call("DELETE", &format!("/api/instances/{iid}"), Value::Null)
            .await;
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert_eq!(
            h.docker.calls(),
            [
                format!("provision {iid}"),
                format!("stats {iid}"),
                format!("teardown {iid}")
            ]
        );
    }

    #[tokio::test]
    async fn hand_edited_config_yml_drives_new_instances() {
        let h = harness(FakeSandbox {
            container: Some("c1".into()),
            ..Default::default()
        })
        .await;
        let pid = h.create_project().await;
        std::fs::write(
            h.project_dir.join(".handover/config.yml"),
            "sandbox_mode: docker\nmem_limit: 3g\ncustom_env_vars:\n  FOO: bar\n",
        )
        .unwrap();
        let (status, inst) = h
            .call("POST", "/api/instances/start", json!({ "project_id": pid }))
            .await;
        assert_eq!(status, StatusCode::OK, "{inst}");
        assert_eq!(inst["sandbox_mode"], "docker");
        assert_eq!(inst["mem_limit"], "3g");
        assert_eq!(inst["custom_env_vars"]["FOO"], "bar");
        let (_, list) = h.call("GET", "/api/projects", Value::Null).await;
        assert_eq!(list[0]["config"]["mem_limit"], "3g");
    }

    #[tokio::test]
    async fn explicit_mode_choice_overrides_the_config() {
        let h = harness(FakeSandbox::default()).await;
        let pid = h.create_project().await; // config says docker
        let (_, inst) = h
            .call(
                "POST",
                "/api/instances/start",
                json!({ "project_id": pid, "sandbox_mode": "native" }),
            )
            .await;
        assert_eq!(inst["sandbox_mode"], "native");
        assert!(h.docker.calls().is_empty());
    }

    #[tokio::test]
    async fn unavailable_sandbox_is_a_503() {
        let h = harness(FakeSandbox {
            fail_provision: true,
            ..Default::default()
        })
        .await;
        let pid = h.create_project().await;
        let (status, _) = h
            .call("POST", "/api/instances/start", json!({ "project_id": pid }))
            .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert!(!h.ctx.projects.has_instances().await);
    }

    #[tokio::test]
    async fn native_instances_never_touch_docker() {
        let h = harness(FakeSandbox::default()).await;
        let pid = h.create_project().await;
        let (status, inst) = h
            .call(
                "POST",
                "/api/instances/start",
                json!({ "project_id": pid, "sandbox_mode": "native" }),
            )
            .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(inst["container_id"], Value::Null);
        assert!(inst.get("mem_limit").is_none());
        h.call("POST", &format!("/api/projects/{pid}/unload"), Value::Null)
            .await;
        assert!(h.docker.calls().is_empty());
    }

    #[tokio::test]
    async fn unknown_choices_are_rejected_with_400() {
        let h = harness(FakeSandbox::default()).await;
        let pid = h.create_project().await;
        let (status, body) = h
            .call(
                "PUT",
                &format!("/api/projects/{pid}/config"),
                json!({ "sandbox_mode": "vm" }),
            )
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(body["detail"].as_str().unwrap().contains("sandbox_mode"));
    }

    #[tokio::test]
    async fn saved_config_round_trips_and_renames_the_project() {
        let h = harness(FakeSandbox::default()).await;
        let pid = h.create_project().await;
        let (status, _) = h
            .call(
                "PUT",
                &format!("/api/projects/{pid}/config"),
                json!({ "project_name": "Renamed", "sandbox_mode": "native", "handoff_template": "rust-cli" }),
            )
            .await;
        assert_eq!(status, StatusCode::OK);
        let (_, cfg) = h
            .call("GET", &format!("/api/projects/{pid}/config"), Value::Null)
            .await;
        assert_eq!(cfg["handoff_template"], "rust-cli");
        assert_eq!(cfg["sandbox_mode"], "native");
        let (_, list) = h.call("GET", "/api/projects", Value::Null).await;
        assert_eq!(list[0]["name"], "Renamed");
        assert_eq!(list[0]["config"]["project_name"], "Renamed");
    }

    #[tokio::test]
    async fn project_list_carries_open_instances_oldest_first() {
        let h = harness(FakeSandbox::default()).await;
        let pid = h.create_project().await;
        let mut opened = Vec::new();
        for _ in 0..3 {
            let (_, inst) = h
                .call(
                    "POST",
                    "/api/instances/start",
                    json!({ "project_id": pid, "sandbox_mode": "native" }),
                )
                .await;
            opened.push(inst["id"].as_str().unwrap().to_string());
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        let (_, list) = h.call("GET", "/api/projects", Value::Null).await;
        let listed: Vec<&str> = list[0]["instances"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["id"].as_str().unwrap())
            .collect();
        assert_eq!(listed, opened);
    }

    #[tokio::test]
    async fn an_instance_with_a_container_keeps_the_backend_busy() {
        let h = harness(FakeSandbox {
            container: Some("c1".into()),
            ..Default::default()
        })
        .await;
        let pid = h.create_project().await;
        let (_, inst) = h
            .call("POST", "/api/instances/start", json!({ "project_id": pid }))
            .await;
        // No shell attached yet, but the container would be lost.
        let (_, ping) = h.call("GET", "/api/ping", Value::Null).await;
        assert_eq!(ping["shells"], 0);
        assert_eq!(ping["busy"], 1);
        let (_, reply) = h
            .call("POST", "/api/shutdown", json!({ "only_if_idle": true }))
            .await;
        assert_eq!(reply["stopping"], false);

        let iid = inst["id"].as_str().unwrap();
        h.call("DELETE", &format!("/api/instances/{iid}"), Value::Null)
            .await;
        let (_, ping) = h.call("GET", "/api/ping", Value::Null).await;
        assert_eq!(ping["busy"], 0);
    }

    /// An `Activity` whose clock started `secs` ago.
    fn activity_started_ago(secs: u64) -> Arc<Activity> {
        let activity = Activity::default();
        Arc::new(Activity {
            start: activity.start - std::time::Duration::from_secs(secs),
            ..activity
        })
    }

    #[test]
    fn a_running_request_is_never_idle() {
        let activity = activity_started_ago(120);
        let guard = activity.begin();
        activity.last_ms.store(0, Ordering::Relaxed); // as if it began long ago
        assert_eq!(activity.idle_secs(), 0);
        drop(guard);
        assert!(activity.idle_secs() < 5);
    }

    #[test]
    fn idle_time_counts_from_the_last_request() {
        let activity = activity_started_ago(120);
        assert!(activity.idle_secs() >= 119, "no request yet");
        activity.touch();
        assert!(activity.idle_secs() < 5);
    }

    #[tokio::test]
    async fn idle_shutdown_signals_the_server_to_stop() {
        let h = harness(FakeSandbox::default()).await;
        let (_, body) = h.call("POST", "/api/shutdown", json!({})).await;
        assert_eq!(body["stopping"], true);
        tokio::time::timeout(std::time::Duration::from_secs(2), h.ctx.shutdown.notified())
            .await
            .expect("shutdown was not signalled");
    }

    #[tokio::test]
    async fn handoff_failures_carry_kind_and_message() {
        let h = harness(FakeSandbox::default()).await;
        let pid = h.create_project().await;
        let mut ids = Vec::new();
        for _ in 0..2 {
            let (_, inst) = h
                .call(
                    "POST",
                    "/api/instances/start",
                    json!({ "project_id": pid, "sandbox_mode": "native" }),
                )
                .await;
            ids.push(inst["id"].as_str().unwrap().to_string());
        }
        // Not a git repo.
        let (status, body) = h
            .call(
                "POST",
                "/api/handoff",
                json!({ "project_id": pid, "from_instance_id": ids[0],
                        "to_instance_id": ids[1], "method": "git",
                        "task_description": "t" }),
            )
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["status"], "error");
        assert_eq!(body["kind"], "not_git_repo");
        // A repo, but no shell is running in the target.
        git2::Repository::init(&h.project_dir).unwrap();
        let (status, body) = h
            .call(
                "POST",
                "/api/handoff",
                json!({ "project_id": pid, "from_instance_id": ids[0],
                        "to_instance_id": ids[1], "method": "git",
                        "task_description": "t" }),
            )
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["kind"], "target_not_running");
        assert!(body["message"].as_str().unwrap().contains("to_instance"));
    }

    #[tokio::test]
    async fn broadcast_resumes_a_suspended_project_first() {
        let h = harness(FakeSandbox {
            container: Some("c1".into()),
            ..Default::default()
        })
        .await;
        let pid = h.create_project().await;
        h.call("POST", "/api/instances/start", json!({ "project_id": pid }))
            .await;
        assert!(h.ctx.projects.suspend(&pid).await);
        let (status, _) = h
            .call(
                "POST",
                &format!("/api/projects/{pid}/broadcast"),
                json!({ "prompt": "hi" }),
            )
            .await;
        assert_eq!(status, StatusCode::OK);
        assert!(h.docker.calls().iter().any(|c| c.starts_with("resume ")));
    }

    #[tokio::test]
    async fn suspended_project_resumes_its_instances_on_activate() {
        let h = harness(FakeSandbox {
            container: Some("c1".into()),
            ..Default::default()
        })
        .await;
        let pid = h.create_project().await;
        h.call("POST", "/api/instances/start", json!({ "project_id": pid }))
            .await;
        assert!(h.ctx.projects.suspend(&pid).await);
        h.call(
            "POST",
            &format!("/api/projects/{pid}/activate"),
            Value::Null,
        )
        .await;
        assert!(h.docker.calls().iter().any(|c| c.starts_with("resume ")));
        assert_eq!(
            h.ctx.projects.project(&pid).await.unwrap().state,
            crate::model::ProjectState::Active
        );
    }

    #[test]
    fn validate_project_path_accepts_existing_directory() {
        let dir = tempfile::tempdir().unwrap();
        let validated = validate_project_path(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(
            PathBuf::from(validated),
            std::fs::canonicalize(dir.path()).unwrap()
        );
    }

    #[test]
    fn validate_project_path_rejects_missing_directory() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing");
        assert!(validate_project_path(missing.to_str().unwrap()).is_err());
    }
}
