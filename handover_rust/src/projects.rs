//! Projects and their Instances (see GLOSSARY.md), and the rules that tie
//! them together.
//!
//! [`Projects`] is the only owner of this state. Callers (HTTP handlers, the
//! Governor) ask for whole operations: create, configure, activate, resume,
//! suspend, unload, open and close an Instance. Lock ordering, persistence,
//! the Sandbox, and ending shells are handled here, so each rule lives in
//! one place:
//!
//! - A Project's display name is its config's `project_name`.
//! - A new Instance takes its settings from the Project's effective config.
//! - Instances live in memory only. After a backend restart nothing is
//!   paused, so no Project comes back Suspended.
//! - Closing an Instance ends its shell before tearing down its Sandbox, and
//!   a shell that was still starting can't outlive it.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use portable_pty::CommandBuilder;
use serde::Serialize;
use serde_json::Value;
use tokio::sync::{Mutex, RwLock};
use tracing::warn;
use uuid::Uuid;

use crate::ai_tools::Tool;
use crate::appearance::{Appearance, APPEARANCE_KEY};
use crate::local_config;
use crate::model::{
    basename_from_path, instance_name, Instance, Project, ProjectConfig, ProjectState,
    ResourceStats, SandboxMode,
};
use crate::pty::Terminals;
use crate::sandbox::{ProvisionRequest, SandboxError, Sandboxes};
use crate::shell::{PreferencesUpdate, TerminalPreferences, PREFERENCES_KEY};
use crate::state::{self, unix_secs, Snapshot};
use crate::ttl_cache::TtlCache;

#[derive(Debug)]
pub enum ProjectError {
    ProjectNotFound,
    InstanceNotFound,
    Sandbox(SandboxError),
    /// The project's settings file needs fixing by the user.
    InvalidSettings(String),
    /// A value the user gave can't be used (the message says why).
    InvalidInput(String),
    Storage(anyhow::Error),
}

impl ProjectError {
    /// A settings-file mistake is the user's to fix; anything else is ours.
    fn from_settings(e: anyhow::Error) -> Self {
        match e.downcast_ref::<local_config::InvalidSettingsFile>() {
            Some(invalid) => Self::InvalidSettings(invalid.0.clone()),
            None => Self::Storage(e),
        }
    }
}

impl std::fmt::Display for ProjectError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::ProjectNotFound => write!(f, "Project not found"),
            Self::InstanceNotFound => write!(f, "Instance not found"),
            Self::Sandbox(e) => write!(f, "{e}"),
            Self::InvalidSettings(message) | Self::InvalidInput(message) => f.write_str(message),
            Self::Storage(e) => write!(f, "{e:#}"),
        }
    }
}

impl From<SandboxError> for ProjectError {
    fn from(e: SandboxError) -> Self {
        Self::Sandbox(e)
    }
}

pub type ProjectResult<T> = Result<T, ProjectError>;

/// A Project as the UI sees it: its record (named after its config), its
/// effective config, and its open Instances oldest first.
#[derive(Serialize, Debug)]
pub struct ProjectView {
    #[serde(flatten)]
    pub project: Project,
    pub config: ProjectConfig,
    pub instances: Vec<Instance>,
    /// Set when the project's settings file is broken; `config` is then the
    /// last saved copy.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings_error: Option<String>,
}

/// One Instance in a Project's resource report.
pub struct InstanceResources {
    pub instance: Instance,
    pub shell_running: bool,
    pub stats: ResourceStats,
}

#[derive(Default)]
struct Inner {
    projects: HashMap<String, Project>,
    configs: HashMap<String, ProjectConfig>,
    instances: HashMap<String, Instance>,
    last_active: HashMap<String, f64>,
    focused: Option<String>,
    app_config: Value,
}

impl Inner {
    fn instances_of(&self, project_id: &str) -> Vec<Instance> {
        let mut list: Vec<Instance> = self
            .instances
            .values()
            .filter(|i| i.project_id == project_id)
            .cloned()
            .collect();
        list.sort_by(|a, b| {
            a.opened_at
                .total_cmp(&b.opened_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        list
    }

    fn stored_config(&self, project: &Project) -> ProjectConfig {
        self.configs
            .get(&project.id)
            .cloned()
            .unwrap_or_else(|| ProjectConfig::defaults_for(&project.path))
    }

    fn snapshot(&self) -> Snapshot {
        Snapshot {
            projects: self.projects.clone(),
            configs: self.configs.clone(),
            last_active: self.last_active.clone(),
            app_config: self.app_config.clone(),
        }
    }
}

pub struct Projects {
    inner: RwLock<Inner>,
    persist_path: PathBuf,
    /// Held across snapshot + write so saves land in order.
    save_lock: Mutex<()>,
    /// Held while pausing or resuming containers, so a suspend and an
    /// activate/resume never interleave and leave the state wrong.
    pause_lock: Mutex<()>,
    sandboxes: Sandboxes,
    terminals: Arc<Terminals>,
    /// Recent stats per Instance, shared by everyone asking at once.
    stats: TtlCache<ResourceStats>,
    /// The AI Tool each Instance was running when last checked.
    tools: TtlCache<Option<Tool>>,
}

impl Projects {
    /// Loads saved Projects (a missing or unreadable file starts empty).
    pub async fn load(
        persist_path: PathBuf,
        sandboxes: Sandboxes,
        terminals: Arc<Terminals>,
    ) -> Arc<Self> {
        let snapshot = match state::load(&persist_path).await {
            Ok(s) => s,
            Err(e) => {
                warn!("[startup] failed to load saved state: {e:#}");
                Snapshot::default()
            }
        };
        let mut projects = snapshot.projects;
        // Instances aren't saved, so nothing is paused after a restart.
        for p in projects.values_mut() {
            p.state = ProjectState::Active;
        }
        Arc::new(Self {
            inner: RwLock::new(Inner {
                projects,
                configs: snapshot.configs,
                instances: HashMap::new(),
                last_active: snapshot.last_active,
                focused: None,
                app_config: snapshot.app_config,
            }),
            persist_path,
            save_lock: Mutex::new(()),
            pause_lock: Mutex::new(()),
            sandboxes,
            terminals,
            stats: TtlCache::default(),
            tools: TtlCache::default(),
        })
    }

    async fn persist(&self) -> ProjectResult<()> {
        let _order = self.save_lock.lock().await;
        let snapshot = self.inner.read().await.snapshot();
        state::save(&self.persist_path, &snapshot)
            .await
            .map_err(ProjectError::Storage)
    }

    async fn persist_or_warn(&self, what: &str) {
        if let Err(e) = self.persist().await {
            warn!("failed to save state after {what}: {e}");
        }
    }

    // ── Reading ────────────────────────────────────────────────────────────

    pub async fn project(&self, project_id: &str) -> ProjectResult<Project> {
        self.inner
            .read()
            .await
            .projects
            .get(project_id)
            .cloned()
            .ok_or(ProjectError::ProjectNotFound)
    }

    pub async fn instance(&self, instance_id: &str) -> ProjectResult<Instance> {
        self.inner
            .read()
            .await
            .instances
            .get(instance_id)
            .cloned()
            .ok_or(ProjectError::InstanceNotFound)
    }

    /// A Project's Instances, oldest first (the order its tabs show).
    pub async fn instances_of(&self, project_id: &str) -> Vec<Instance> {
        self.inner.read().await.instances_of(project_id)
    }

    /// Whether any Instance exists (running shells or not).
    #[cfg(test)]
    pub async fn has_instances(&self) -> bool {
        !self.inner.read().await.instances.is_empty()
    }

    /// How many Instances still hold work that stopping the backend would
    /// lose: a running shell, or a container (torn down on exit). The
    /// backend counts as idle exactly when this is 0.
    pub async fn busy_instances(&self) -> usize {
        let instances: Vec<(String, bool)> = self
            .inner
            .read()
            .await
            .instances
            .values()
            .map(|i| (i.id.clone(), i.container_id.is_some()))
            .collect();
        let ids: Vec<&str> = instances.iter().map(|(id, _)| id.as_str()).collect();
        let shells = self.terminals.running_shells(&ids).await;
        instances
            .iter()
            .filter(|(id, has_container)| *has_container || shells.contains_key(id))
            .count()
    }

    /// The saved config with the project folder's `config.yml` on top.
    pub async fn effective_config(&self, project_id: &str) -> ProjectResult<ProjectConfig> {
        let (project, stored) = {
            let inner = self.inner.read().await;
            let project = inner
                .projects
                .get(project_id)
                .cloned()
                .ok_or(ProjectError::ProjectNotFound)?;
            let stored = inner.stored_config(&project);
            (project, stored)
        };
        local_config::effective_config(&project.path, stored)
            .await
            .map_err(ProjectError::from_settings)
    }

    fn view(mut project: Project, config: ProjectConfig, instances: Vec<Instance>) -> ProjectView {
        project.name = display_name(&config, &project);
        ProjectView {
            project,
            config,
            instances,
            settings_error: None,
        }
    }

    pub async fn list(&self) -> Vec<ProjectView> {
        let entries: Vec<(Project, ProjectConfig, Vec<Instance>)> = {
            let inner = self.inner.read().await;
            inner
                .projects
                .values()
                .map(|p| (p.clone(), inner.stored_config(p), inner.instances_of(&p.id)))
                .collect()
        };
        let mut out = Vec::with_capacity(entries.len());
        for (project, stored, instances) in entries {
            // The list still shows the project with its last saved settings,
            // but says why they may be out of date.
            let (config, settings_error) =
                match local_config::effective_config(&project.path, stored.clone()).await {
                    Ok(c) => (c, None),
                    Err(e) => {
                        warn!("unreadable config.yml for {}: {e:#}", project.path);
                        (stored, Some(ProjectError::from_settings(e).to_string()))
                    }
                };
            let mut view = Self::view(project, config, instances);
            view.settings_error = settings_error;
            out.push(view);
        }
        out
    }

    // ── Project lifecycle ──────────────────────────────────────────────────

    /// `path` must already be validated (an existing directory).
    pub async fn create(
        &self,
        path: String,
        sandbox_mode: SandboxMode,
    ) -> ProjectResult<ProjectView> {
        let project = Project {
            id: Uuid::new_v4().to_string(),
            name: basename_from_path(&path),
            path,
            state: ProjectState::Active,
        };
        // A folder may already carry (team-shared) Project Settings: keep
        // them. The file is written only when there is none, or when the
        // chosen Default Sandbox Mode differs from the file's.
        let mut config = ProjectConfig::defaults_for(&project.path);
        let write_file = match local_config::read_local_config(&project.path).await {
            Ok(Some(existing)) => {
                existing.apply_to(&mut config);
                config.sandbox_mode != sandbox_mode
            }
            Ok(None) => true,
            Err(e) => {
                // Never overwrite a file we couldn't read.
                warn!("keeping unreadable .handover/config.yml as is: {e:#}");
                false
            }
        };
        config.sandbox_mode = sandbox_mode;
        {
            let mut inner = self.inner.write().await;
            inner.projects.insert(project.id.clone(), project.clone());
            inner.configs.insert(project.id.clone(), config.clone());
            inner.last_active.insert(project.id.clone(), unix_secs());
        }
        if write_file {
            if let Err(e) = local_config::write_local_config(&project.path, &config).await {
                warn!("failed to write .handover/config.yml on create: {e}");
            }
        }
        self.persist().await?;
        Ok(Self::view(project, config, Vec::new()))
    }

    /// Saves new settings to the app and to the project's `config.yml`.
    pub async fn configure(
        &self,
        project_id: &str,
        mut config: ProjectConfig,
    ) -> ProjectResult<ProjectConfig> {
        let path = {
            let mut inner = self.inner.write().await;
            let project = inner
                .projects
                .get_mut(project_id)
                .ok_or(ProjectError::ProjectNotFound)?;
            if config.project_name.trim().is_empty() {
                config.project_name = basename_from_path(&project.path);
            }
            project.name = config.project_name.clone();
            let path = project.path.clone();
            inner.configs.insert(project_id.to_string(), config.clone());
            path
        };
        local_config::write_local_config(&path, &config)
            .await
            .map_err(ProjectError::Storage)?;
        self.persist().await?;
        Ok(config)
    }

    /// Focuses the Project (the Governor never suspends it), resuming it if
    /// it was suspended.
    pub async fn activate(&self, project_id: &str) -> ProjectResult<()> {
        let _pausing = self.pause_lock.lock().await;
        let suspended = {
            let mut inner = self.inner.write().await;
            let state = inner
                .projects
                .get(project_id)
                .ok_or(ProjectError::ProjectNotFound)?
                .state;
            inner.focused = Some(project_id.to_string());
            inner
                .last_active
                .insert(project_id.to_string(), unix_secs());
            state == ProjectState::Suspended
        };
        if suspended {
            if let Err(e) = self.resume_instances(project_id).await {
                warn!("failed to resume instances while activating project: {e}");
            }
        }
        self.persist().await
    }

    /// Unfreezes every Instance; fails if any can't be resumed.
    pub async fn resume(&self, project_id: &str) -> ProjectResult<()> {
        let _pausing = self.pause_lock.lock().await;
        self.project(project_id).await?;
        self.resume_instances(project_id).await?;
        self.inner
            .write()
            .await
            .last_active
            .insert(project_id.to_string(), unix_secs());
        self.persist().await
    }

    async fn resume_instances(&self, project_id: &str) -> Result<(), SandboxError> {
        for instance in self.instances_of(project_id).await {
            self.sandboxes
                .for_instance(&instance)
                .resume(&instance)
                .await?;
        }
        if let Some(p) = self.inner.write().await.projects.get_mut(project_id) {
            p.state = ProjectState::Active;
        }
        Ok(())
    }

    /// Resumes the Project if it is suspended, so prompts can be delivered.
    pub async fn ensure_active(&self, project_id: &str) -> ProjectResult<()> {
        let _pausing = self.pause_lock.lock().await;
        if self.project(project_id).await?.state == ProjectState::Suspended {
            self.resume_instances(project_id).await?;
            self.persist_or_warn("resuming a project").await;
        }
        Ok(())
    }

    /// Freezes the Project's Instances. False if nothing could be paused,
    /// or if the Project was focused (e.g. activated while the Governor
    /// was deciding) or already suspended.
    pub async fn suspend(&self, project_id: &str) -> bool {
        let _pausing = self.pause_lock.lock().await;
        {
            let inner = self.inner.read().await;
            let Some(project) = inner.projects.get(project_id) else {
                return false;
            };
            if project.state == ProjectState::Suspended
                || inner.focused.as_deref() == Some(project_id)
            {
                return false;
            }
        }
        let mut paused = 0;
        for instance in self.instances_of(project_id).await {
            match self
                .sandboxes
                .for_instance(&instance)
                .suspend(&instance)
                .await
            {
                Ok(true) => paused += 1,
                Ok(false) => {}
                Err(e) => warn!("failed to suspend instance {}: {e}", instance.id),
            }
        }
        if paused == 0 {
            return false;
        }
        if let Some(p) = self.inner.write().await.projects.get_mut(project_id) {
            p.state = ProjectState::Suspended;
        }
        self.persist_or_warn("suspending a project").await;
        true
    }

    /// Projects the Governor may suspend, least recently active first: not
    /// focused, not already suspended, and with at least one container.
    pub async fn suspend_candidates(&self) -> Vec<String> {
        let inner = self.inner.read().await;
        let mut candidates: Vec<(f64, String)> = inner
            .projects
            .values()
            .filter(|p| inner.focused.as_deref() != Some(p.id.as_str()))
            .filter(|p| p.state != ProjectState::Suspended)
            .filter(|p| {
                inner
                    .instances
                    .values()
                    .any(|i| i.project_id == p.id && i.container_id().is_some())
            })
            .map(|p| {
                let t = inner.last_active.get(&p.id).copied().unwrap_or(0.0);
                (t, p.id.clone())
            })
            .collect();
        candidates.sort_by(|a, b| a.0.total_cmp(&b.0));
        candidates.into_iter().map(|(_, id)| id).collect()
    }

    /// Closes every Instance and forgets the Project. False if it was unknown.
    pub async fn unload(&self, project_id: &str) -> bool {
        let removed: Vec<Instance> = {
            let mut inner = self.inner.write().await;
            if inner.projects.remove(project_id).is_none() {
                return false;
            }
            inner.configs.remove(project_id);
            inner.last_active.remove(project_id);
            if inner.focused.as_deref() == Some(project_id) {
                inner.focused = None;
            }
            let ids: Vec<String> = inner
                .instances
                .values()
                .filter(|i| i.project_id == project_id)
                .map(|i| i.id.clone())
                .collect();
            ids.iter()
                .filter_map(|id| inner.instances.remove(id))
                .collect()
        };
        for instance in removed {
            self.release(&instance).await;
        }
        self.persist_or_warn("unloading a project").await;
        true
    }

    // ── Instances ──────────────────────────────────────────────────────────

    /// Opens an Instance with the Project's effective config; `mode`
    /// overrides the config's Sandbox Mode.
    pub async fn open_instance(
        &self,
        project_id: &str,
        mode: Option<SandboxMode>,
    ) -> ProjectResult<Instance> {
        let project = self.project(project_id).await?;
        let config = self.effective_config(project_id).await?;
        let sandbox_mode = mode.unwrap_or(config.sandbox_mode);
        let prefs = self.terminal_preferences().await;
        // Native Instances always run with the user's own Shell Config.
        let own_shell_config = sandbox_mode == SandboxMode::Docker && prefs.docker_shell_config;
        let id = Uuid::new_v4().to_string();
        let container_id = self
            .sandboxes
            .for_mode(sandbox_mode)
            .provision(ProvisionRequest {
                instance_id: &id,
                project_path: &project.path,
                mem_limit: &config.mem_limit,
                custom_env_vars: &config.custom_env_vars,
                shell: prefs.shell,
                own_shell_config,
            })
            .await?;
        let mut instance = Instance {
            id,
            project_id: project.id,
            sandbox_mode,
            // Only a container enforces the limit; don't report one otherwise.
            mem_limit: container_id.as_ref().map(|_| config.mem_limit),
            container_id,
            custom_env_vars: config.custom_env_vars,
            opened_at: unix_secs(),
            shell: prefs.shell,
            own_shell_config,
            number: 0,
            name: None,
        };
        let kept = {
            let mut inner = self.inner.write().await;
            // The Project may have been unloaded while provisioning.
            let exists = inner.projects.contains_key(project_id);
            if exists {
                // One more than the highest number still open (under the
                // lock, so two Instances opening at once can't share one).
                instance.number = inner
                    .instances
                    .values()
                    .filter(|i| i.project_id == project_id)
                    .map(|i| i.number)
                    .max()
                    .unwrap_or(0)
                    + 1;
                inner
                    .instances
                    .insert(instance.id.clone(), instance.clone());
            }
            exists
        };
        if !kept {
            self.release(&instance).await;
            return Err(ProjectError::ProjectNotFound);
        }
        Ok(instance)
    }

    /// Gives the Instance an Instance Name (trimmed; empty removes it) and
    /// returns it.
    pub async fn rename_instance(
        &self,
        instance_id: &str,
        name: Option<&str>,
    ) -> ProjectResult<Instance> {
        let name = instance_name(name).map_err(ProjectError::InvalidInput)?;
        let mut inner = self.inner.write().await;
        let instance = inner
            .instances
            .get_mut(instance_id)
            .ok_or(ProjectError::InstanceNotFound)?;
        instance.name = name;
        Ok(instance.clone())
    }

    /// Ends the Instance's shell and removes its Sandbox. False if unknown.
    pub async fn close_instance(self: &Arc<Self>, instance_id: &str) -> bool {
        let Some(instance) = self.inner.write().await.instances.remove(instance_id) else {
            return false;
        };
        self.terminals.shutdown(instance_id).await;
        let this = self.clone();
        // Removing a container can take seconds; the UI needn't wait.
        tokio::spawn(async move {
            if let Err(e) = this
                .sandboxes
                .for_instance(&instance)
                .teardown(&instance)
                .await
            {
                warn!("failed to tear down closed instance: {e}");
            }
        });
        true
    }

    async fn release(&self, instance: &Instance) {
        self.terminals.shutdown(&instance.id).await;
        if let Err(e) = self
            .sandboxes
            .for_instance(instance)
            .teardown(instance)
            .await
        {
            warn!("failed to tear down instance {}: {e}", instance.id);
        }
    }

    /// The command that starts the Instance's shell, in its Project folder.
    pub async fn shell_command(&self, instance_id: &str) -> Result<CommandBuilder, String> {
        let (instance, project_path) = {
            let inner = self.inner.read().await;
            let instance = inner
                .instances
                .get(instance_id)
                .cloned()
                .ok_or("Instance not found. Close this terminal and open a new one.")?;
            let path = inner
                .projects
                .get(&instance.project_id)
                .map(|p| p.path.clone());
            (instance, path)
        };
        let cwd = project_path
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .or_else(|| {
                std::env::var("HOME")
                    .ok()
                    .map(PathBuf::from)
                    .filter(|p| p.is_dir())
            });
        self.sandboxes
            .for_instance(&instance)
            .shell_command(&instance, cwd.as_deref())
            .map_err(|e| e.to_string())
    }

    /// What the Instance is using now.
    pub async fn instance_stats(&self, instance_id: &str) -> ProjectResult<ResourceStats> {
        let instance = self.instance(instance_id).await?;
        let pid = self
            .terminals
            .running_shells(&[instance_id])
            .await
            .remove(instance_id)
            .flatten();
        Ok(self.measure(&instance, pid).await)
    }

    /// The Instance's stats, from the cache when they're recent.
    async fn measure(&self, instance: &Instance, shell_pid: Option<u32>) -> ResourceStats {
        self.stats
            .get(&instance.id, || {
                self.sandboxes
                    .for_instance(instance)
                    .stats(instance, shell_pid)
            })
            .await
    }

    /// The AI Tool or Model Server each open Instance is running (`None`
    /// for neither), checked at most every couple of seconds.
    pub async fn instance_tools(&self) -> Vec<(String, Option<Tool>)> {
        let instances: Vec<Instance> = self
            .inner
            .read()
            .await
            .instances
            .values()
            .cloned()
            .collect();
        let ids: Vec<&str> = instances.iter().map(|i| i.id.as_str()).collect();
        let shells = self.terminals.running_shells(&ids).await;
        let tools = futures::future::join_all(instances.iter().map(|i| {
            let pid = shells.get(&i.id).copied().flatten();
            self.tools
                .get(&i.id, move || self.sandboxes.for_instance(i).tool(i, pid))
        }))
        .await;
        instances.into_iter().map(|i| i.id).zip(tools).collect()
    }

    /// Each of the Project's Instances (oldest first), whether its shell is
    /// running, and what it is using.
    pub async fn resources(&self, project_id: &str) -> ProjectResult<Vec<InstanceResources>> {
        self.project(project_id).await?;
        let instances = self.instances_of(project_id).await;
        let ids: Vec<&str> = instances.iter().map(|i| i.id.as_str()).collect();
        let shells = self.terminals.running_shells(&ids).await;
        let stats = futures::future::join_all(instances.iter().map(|i| {
            let pid = shells.get(&i.id).copied().flatten();
            self.measure(i, pid)
        }))
        .await;
        Ok(instances
            .into_iter()
            .zip(stats)
            .map(|(instance, stats)| InstanceResources {
                shell_running: shells.contains_key(&instance.id),
                instance,
                stats,
            })
            .collect())
    }

    /// Whether `mode` can be used right now.
    pub async fn sandbox_health(&self, mode: SandboxMode) -> Result<(), SandboxError> {
        self.sandboxes.for_mode(mode).health().await
    }

    /// Closes every Instance (on backend exit) and saves.
    pub async fn shutdown_all(&self) {
        let all: Vec<Instance> = self
            .inner
            .write()
            .await
            .instances
            .drain()
            .map(|(_, i)| i)
            .collect();
        for instance in all {
            self.release(&instance).await;
        }
        self.persist_or_warn("shutting down").await;
    }

    // ── App settings ───────────────────────────────────────────────────────

    /// The user's Terminal Preferences for new Instances.
    pub async fn terminal_preferences(&self) -> TerminalPreferences {
        TerminalPreferences::from_app_config(&self.inner.read().await.app_config)
    }

    /// Saves what the user changed; open Instances keep theirs.
    pub async fn update_terminal_preferences(&self, update: PreferencesUpdate) {
        {
            let mut inner = self.inner.write().await;
            let saved = TerminalPreferences::merged_saved(&inner.app_config, update);
            if let Some(map) = inner.app_config.as_object_mut() {
                map.insert(PREFERENCES_KEY.to_string(), saved);
            }
        }
        self.persist_or_warn("updating Terminal Preferences").await;
    }

    /// The user's Appearance (Theme and imported Themes).
    pub async fn appearance(&self) -> Appearance {
        Appearance::from_app_config(&self.inner.read().await.app_config)
    }

    /// Saves a checked Appearance in place of the old one.
    pub async fn set_appearance(&self, appearance: Appearance) {
        {
            let mut inner = self.inner.write().await;
            let saved = serde_json::to_value(appearance).unwrap_or(Value::Null);
            if let Some(map) = inner.app_config.as_object_mut() {
                map.insert(APPEARANCE_KEY.to_string(), saved);
            }
        }
        self.persist_or_warn("updating Appearance").await;
    }
}

fn display_name(config: &ProjectConfig, project: &Project) -> String {
    [config.project_name.as_str(), project.name.as_str()]
        .into_iter()
        .find(|s| !s.trim().is_empty())
        .map(String::from)
        .unwrap_or_else(|| basename_from_path(&project.path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox::fake::FakeSandbox;
    use crate::sandbox::NativeSandbox;

    struct Fixture {
        dir: tempfile::TempDir,
        folder: String,
        state_file: PathBuf,
        docker: Arc<FakeSandbox>,
        projects: Arc<Projects>,
    }

    impl Fixture {
        /// Another project folder (each has its own config.yml).
        fn folder(&self, name: &str) -> String {
            let path = self.dir.path().join(name);
            std::fs::create_dir_all(&path).unwrap();
            path.to_str().unwrap().into()
        }
    }

    async fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("proj");
        std::fs::create_dir(&folder).unwrap();
        let docker = Arc::new(FakeSandbox {
            container: Some("c1".into()),
            ..Default::default()
        });
        let state_file = dir.path().join("state.json");
        let projects = Projects::load(
            state_file.clone(),
            Sandboxes::new(Arc::new(NativeSandbox::default()), docker.clone()),
            Terminals::new(),
        )
        .await;
        Fixture {
            folder: folder.to_str().unwrap().into(),
            dir,
            state_file,
            docker,
            projects,
        }
    }

    #[tokio::test]
    async fn governor_suspends_least_recent_unfocused_project_with_containers() {
        let f = fixture().await;
        let a = f
            .projects
            .create(f.folder("a"), SandboxMode::Docker)
            .await
            .unwrap();
        let b = f
            .projects
            .create(f.folder("b"), SandboxMode::Docker)
            .await
            .unwrap();
        let native = f
            .projects
            .create(f.folder("n"), SandboxMode::Native)
            .await
            .unwrap();
        for p in [&a, &b] {
            f.projects.open_instance(&p.project.id, None).await.unwrap();
        }
        f.projects
            .open_instance(&native.project.id, None)
            .await
            .unwrap();
        f.projects.activate(&b.project.id).await.unwrap();

        let candidates = f.projects.suspend_candidates().await;
        assert_eq!(candidates, std::slice::from_ref(&a.project.id));
        assert!(f.projects.suspend(&a.project.id).await);
        assert_eq!(
            f.projects.project(&a.project.id).await.unwrap().state,
            ProjectState::Suspended
        );
        assert!(f.projects.suspend_candidates().await.is_empty());
    }

    #[tokio::test]
    async fn suspended_state_does_not_survive_a_restart() {
        let f = fixture().await;
        let p = f
            .projects
            .create(f.folder.clone(), SandboxMode::Docker)
            .await
            .unwrap();
        f.projects.open_instance(&p.project.id, None).await.unwrap();
        assert!(f.projects.suspend(&p.project.id).await);

        let reloaded = Projects::load(
            f.state_file.clone(),
            Sandboxes::new(
                Arc::new(NativeSandbox::default()),
                Arc::new(FakeSandbox::default()),
            ),
            Terminals::new(),
        )
        .await;
        let project = reloaded.project(&p.project.id).await.unwrap();
        assert_eq!(project.state, ProjectState::Active);
    }

    #[tokio::test]
    async fn unload_tears_down_every_instance_and_forgets_the_project() {
        let f = fixture().await;
        let p = f
            .projects
            .create(f.folder.clone(), SandboxMode::Docker)
            .await
            .unwrap();
        let i = f.projects.open_instance(&p.project.id, None).await.unwrap();
        assert!(f.projects.unload(&p.project.id).await);
        assert!(f.docker.calls().contains(&format!("teardown {}", i.id)));
        assert!(matches!(
            f.projects.instance(&i.id).await,
            Err(ProjectError::InstanceNotFound)
        ));
        assert!(f.projects.list().await.is_empty());
        assert!(!f.projects.unload(&p.project.id).await);
    }

    #[tokio::test]
    async fn configure_renames_the_project() {
        let f = fixture().await;
        let p = f
            .projects
            .create(f.folder.clone(), SandboxMode::Docker)
            .await
            .unwrap();
        let mut cfg = p.config.clone();
        cfg.project_name = "Renamed".into();
        f.projects.configure(&p.project.id, cfg).await.unwrap();
        assert_eq!(f.projects.list().await[0].project.name, "Renamed");
        cfg = ProjectConfig::defaults_for("/x");
        cfg.project_name = "  ".into();
        let saved = f.projects.configure(&p.project.id, cfg).await.unwrap();
        assert_eq!(saved.project_name, "proj");
    }

    #[tokio::test]
    async fn adding_a_folder_keeps_its_existing_settings() {
        let f = fixture().await;
        let file = local_config::config_yml_path(&f.folder);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let team = "# team settings\nproject_name: Team App\nsandbox_mode: native\nmem_limit: 4g\n";
        std::fs::write(&file, team).unwrap();

        let p = f
            .projects
            .create(f.folder.clone(), SandboxMode::Native)
            .await
            .unwrap();
        assert_eq!(p.config.project_name, "Team App");
        assert_eq!(p.config.mem_limit, "4g");
        // Same mode as the file: the file is untouched (comments and all).
        assert_eq!(std::fs::read_to_string(&file).unwrap(), team);
    }

    #[tokio::test]
    async fn choosing_another_mode_when_adding_updates_the_shared_file() {
        let f = fixture().await;
        let file = local_config::config_yml_path(&f.folder);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(
            &file,
            "project_name: Team App\nsandbox_mode: native\nmem_limit: 4g\n",
        )
        .unwrap();

        let p = f
            .projects
            .create(f.folder.clone(), SandboxMode::Docker)
            .await
            .unwrap();
        assert_eq!(p.config.sandbox_mode, SandboxMode::Docker);
        assert_eq!(p.config.mem_limit, "4g");
        let saved = local_config::read_local_config(&f.folder)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(saved.sandbox_mode, Some(SandboxMode::Docker));
        assert_eq!(saved.mem_limit.as_deref(), Some("4g"));
    }

    #[tokio::test]
    async fn an_unreadable_settings_file_is_never_overwritten() {
        let f = fixture().await;
        let file = local_config::config_yml_path(&f.folder);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "sandbox_mode: [oops\n").unwrap();
        f.projects
            .create(f.folder.clone(), SandboxMode::Docker)
            .await
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "sandbox_mode: [oops\n"
        );
    }

    #[tokio::test]
    async fn a_focused_project_is_never_suspended() {
        let f = fixture().await;
        let p = f
            .projects
            .create(f.folder.clone(), SandboxMode::Docker)
            .await
            .unwrap();
        f.projects.open_instance(&p.project.id, None).await.unwrap();
        // The Governor picked it, then the user focused it before the pause.
        f.projects.activate(&p.project.id).await.unwrap();
        assert!(!f.projects.suspend(&p.project.id).await);
        assert_eq!(
            f.projects.project(&p.project.id).await.unwrap().state,
            ProjectState::Active
        );
    }

    #[tokio::test]
    async fn ensure_active_resumes_a_suspended_project() {
        let f = fixture().await;
        let p = f
            .projects
            .create(f.folder.clone(), SandboxMode::Docker)
            .await
            .unwrap();
        f.projects.open_instance(&p.project.id, None).await.unwrap();
        f.projects.suspend(&p.project.id).await;
        f.projects.ensure_active(&p.project.id).await.unwrap();
        assert!(f.docker.calls().iter().any(|c| c.starts_with("resume ")));
        assert_eq!(
            f.projects.project(&p.project.id).await.unwrap().state,
            ProjectState::Active
        );
    }
}
