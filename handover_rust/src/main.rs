// Handlers return `Result<_, Response>` (axum's idiom); the large Err is fine.
#![allow(clippy::result_large_err)]

mod ai_tools;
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
mod routes;
mod sandbox;
mod shell;
mod state;
mod ttl_cache;

use std::net::SocketAddr;
use std::sync::Arc;

use clap::Parser;
use tokio::sync::RwLock;
use tracing_subscriber::EnvFilter;

use crate::docker::DockerRuntime;
use crate::projects::Projects;
use crate::pty::Terminals;
use crate::routes::{Activity, ServerCtx};
use crate::sandbox::{DockerSandbox, NativeSandbox, Sandboxes};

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
        Arc::new(NativeSandbox::default()),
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

    let app = routes::app(ctx.clone(), token);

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
