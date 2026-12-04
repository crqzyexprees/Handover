//! Sandbox Mode behind one seam (see GLOSSARY.md).
//!
//! Everything that differs between a `native` and a `docker` Instance lives
//! here: preparing its environment, tearing it down, pausing it, measuring
//! it, the command its shell runs, and whether the mode is usable at all.
//! Callers pick the adapter once from
//! the Instance's mode and never branch on the mode themselves.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;

use futures::future::BoxFuture;
use futures::FutureExt;
use portable_pty::CommandBuilder;
use tokio::sync::RwLock;

use crate::ai_tools::{self, Proc, Tool};
use crate::docker::{DockerRuntime, SANDBOX_ENV_FILE};
use crate::model::{Instance, ResourceStats, SandboxMode, Shell};
use crate::process_stats;
use crate::ttl_cache::TtlCache;

#[derive(Debug)]
pub enum SandboxError {
    /// The sandbox backend can't be used at all (e.g. Docker isn't running).
    Unavailable(String),
    Failed(anyhow::Error),
}

impl std::fmt::Display for SandboxError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unavailable(m) => write!(f, "{m}"),
            Self::Failed(e) => write!(f, "{e:#}"),
        }
    }
}

impl From<anyhow::Error> for SandboxError {
    fn from(e: anyhow::Error) -> Self {
        Self::Failed(e)
    }
}

pub type SandboxResult<T> = Result<T, SandboxError>;

/// What an Instance needs from its environment before its shell can start.
pub struct ProvisionRequest<'a> {
    pub instance_id: &'a str,
    pub project_path: &'a str,
    pub mem_limit: &'a str,
    pub custom_env_vars: &'a BTreeMap<String, String>,
    pub shell: Shell,
    /// Docker only: copy the user's Shell Config into the sandbox.
    pub own_shell_config: bool,
}

pub trait Sandbox: Send + Sync {
    /// Prepares the environment; returns the container id, if one was made.
    fn provision<'a>(
        &'a self,
        req: ProvisionRequest<'a>,
    ) -> BoxFuture<'a, SandboxResult<Option<String>>>;
    /// Removes whatever `provision` created.
    fn teardown<'a>(&'a self, instance: &'a Instance) -> BoxFuture<'a, SandboxResult<()>>;
    /// Freezes the Instance. Returns false if this mode can't be suspended.
    fn suspend<'a>(&'a self, instance: &'a Instance) -> BoxFuture<'a, SandboxResult<bool>>;
    fn resume<'a>(&'a self, instance: &'a Instance) -> BoxFuture<'a, SandboxResult<()>>;
    /// Zeros when unknown. `shell_pid` is the Instance's running shell, if any.
    fn stats<'a>(
        &'a self,
        instance: &'a Instance,
        shell_pid: Option<u32>,
    ) -> BoxFuture<'a, ResourceStats>;
    /// The AI Tool or Model Server the Instance is running, if any.
    /// `shell_pid` is its running shell. Modes that can't tell say none.
    fn tool<'a>(
        &'a self,
        _instance: &'a Instance,
        _shell_pid: Option<u32>,
    ) -> BoxFuture<'a, Option<Tool>> {
        async { None }.boxed()
    }
    /// The command the Instance's shell runs (`cwd`: the Project folder).
    fn shell_command(
        &self,
        instance: &Instance,
        cwd: Option<&Path>,
    ) -> SandboxResult<CommandBuilder>;
    /// Whether this mode can be used right now.
    fn health(&self) -> BoxFuture<'_, SandboxResult<()>>;
}

// ── Native ─────────────────────────────────────────────────────────────────

/// Runs directly on the host: nothing to provision, can't be frozen.
#[derive(Default)]
pub struct NativeSandbox {
    /// The host's process list, shared by every native Instance's check.
    host_processes: TtlCache<Arc<Vec<Proc>>>,
}

impl Sandbox for NativeSandbox {
    /// Nothing to prepare, but the chosen shell must be installed here.
    fn provision<'a>(
        &'a self,
        req: ProvisionRequest<'a>,
    ) -> BoxFuture<'a, SandboxResult<Option<String>>> {
        async move {
            match req.shell.find_on_host() {
                Some(_) => Ok(None),
                None => Err(shell_not_installed(req.shell)),
            }
        }
        .boxed()
    }

    fn teardown<'a>(&'a self, _instance: &'a Instance) -> BoxFuture<'a, SandboxResult<()>> {
        async { Ok(()) }.boxed()
    }

    fn suspend<'a>(&'a self, _instance: &'a Instance) -> BoxFuture<'a, SandboxResult<bool>> {
        async { Ok(false) }.boxed()
    }

    fn resume<'a>(&'a self, _instance: &'a Instance) -> BoxFuture<'a, SandboxResult<()>> {
        async { Ok(()) }.boxed()
    }

    fn stats<'a>(
        &'a self,
        _instance: &'a Instance,
        shell_pid: Option<u32>,
    ) -> BoxFuture<'a, ResourceStats> {
        async move {
            match shell_pid {
                Some(pid) => {
                    tokio::task::spawn_blocking(move || process_stats::process_tree_stats(pid))
                        .await
                        .unwrap_or_default()
                }
                None => ResourceStats::default(),
            }
        }
        .boxed()
    }

    /// From the shell's process tree.
    fn tool<'a>(
        &'a self,
        _instance: &'a Instance,
        shell_pid: Option<u32>,
    ) -> BoxFuture<'a, Option<Tool>> {
        async move {
            let pid = shell_pid?;
            let procs = self
                .host_processes
                .get("host", || async {
                    Arc::new(
                        tokio::task::spawn_blocking(ai_tools::host_processes)
                            .await
                            .unwrap_or_default(),
                    )
                })
                .await;
            ai_tools::detect(&procs, &[pid])
        }
        .boxed()
    }

    /// The Instance's Shell as a login shell (the user's own Shell Config),
    /// in the Project folder, with the Project's custom env vars.
    fn shell_command(
        &self,
        instance: &Instance,
        cwd: Option<&Path>,
    ) -> SandboxResult<CommandBuilder> {
        let shell = instance
            .shell
            .find_on_host()
            .ok_or_else(|| shell_not_installed(instance.shell))?;
        let mut c = CommandBuilder::new(&shell);
        c.args(["-l", "-i"]);
        c.env("SHELL", &shell);
        if let Some(zdotdir) = native_default_zdotdir(instance.shell) {
            c.env("ZDOTDIR", zdotdir);
        }
        if let Some(cwd) = cwd {
            c.cwd(cwd);
        }
        for (k, v) in &instance.custom_env_vars {
            c.env(k, v);
        }
        c.env("TERM", "xterm-256color");
        Ok(c)
    }

    fn health(&self) -> BoxFuture<'_, SandboxResult<()>> {
        async { Ok(()) }.boxed()
    }
}

/// For zsh with no setup of the user's own: the Default Shell Setup's
/// folder, kept beside Handover's state (never in the user's home).
fn native_default_zdotdir(shell: Shell) -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME")?;
    if shell != Shell::Zsh
        || crate::shell::has_zsh_setup(Path::new(&home), std::env::var_os("ZDOTDIR").as_deref())
    {
        return None;
    }
    let state = crate::state::default_path();
    let data_dir = state.parent()?;
    crate::shell::native_default_zdotdir(data_dir)
        .inspect_err(|e| tracing::warn!("[shell] default zsh setup unavailable: {e}"))
        .ok()
}

fn shell_not_installed(shell: Shell) -> SandboxError {
    SandboxError::Unavailable(format!(
        "{name} isn't installed on this computer. Install {name}, or switch new terminals to the other shell.",
        name = shell.name()
    ))
}

// ── Docker ─────────────────────────────────────────────────────────────────

/// One container per Instance. Connects to Docker lazily, so the app works
/// without Docker until a docker Instance is needed.
pub struct DockerSandbox {
    slot: Arc<RwLock<Option<Arc<DockerRuntime>>>>,
}

impl DockerSandbox {
    pub fn new(slot: Arc<RwLock<Option<Arc<DockerRuntime>>>>) -> Self {
        Self { slot }
    }

    pub async fn runtime(&self) -> SandboxResult<Arc<DockerRuntime>> {
        if let Some(rt) = self.slot.read().await.clone() {
            return Ok(rt);
        }
        let mut slot = self.slot.write().await;
        if let Some(rt) = slot.clone() {
            return Ok(rt);
        }
        let rt = Arc::new(
            DockerRuntime::new()
                .map_err(|e| SandboxError::Unavailable(format!("Docker is not available: {e}")))?,
        );
        *slot = Some(rt.clone());
        Ok(rt)
    }
}

impl Sandbox for DockerSandbox {
    fn provision<'a>(
        &'a self,
        req: ProvisionRequest<'a>,
    ) -> BoxFuture<'a, SandboxResult<Option<String>>> {
        async move {
            let rt = self.runtime().await?;
            let id = rt
                .start_container(
                    req.project_path,
                    req.instance_id,
                    req.mem_limit,
                    req.custom_env_vars,
                    req.own_shell_config.then_some(req.shell),
                )
                .await?;
            Ok(Some(id))
        }
        .boxed()
    }

    fn teardown<'a>(&'a self, instance: &'a Instance) -> BoxFuture<'a, SandboxResult<()>> {
        async move {
            let rt = self.runtime().await?;
            if let Some(cid) = instance.container_id() {
                rt.stop_container(cid).await?;
            }
            rt.forget_instance(&instance.id);
            Ok(())
        }
        .boxed()
    }

    fn suspend<'a>(&'a self, instance: &'a Instance) -> BoxFuture<'a, SandboxResult<bool>> {
        async move {
            let Some(cid) = instance.container_id() else {
                return Ok(false);
            };
            self.runtime().await?.pause_container(cid).await?;
            Ok(true)
        }
        .boxed()
    }

    fn resume<'a>(&'a self, instance: &'a Instance) -> BoxFuture<'a, SandboxResult<()>> {
        async move {
            if let Some(cid) = instance.container_id() {
                self.runtime().await?.resume_container(cid).await?;
            }
            Ok(())
        }
        .boxed()
    }

    fn stats<'a>(
        &'a self,
        instance: &'a Instance,
        _shell_pid: Option<u32>,
    ) -> BoxFuture<'a, ResourceStats> {
        async move {
            match (self.runtime().await, instance.container_id()) {
                (Ok(rt), Some(cid)) => rt.get_container_stats(cid).await,
                _ => ResourceStats::default(),
            }
        }
        .boxed()
    }

    /// From the container's process list.
    fn tool<'a>(
        &'a self,
        instance: &'a Instance,
        _shell_pid: Option<u32>,
    ) -> BoxFuture<'a, Option<Tool>> {
        async move {
            let rt = self.runtime().await.ok()?;
            let procs = rt.container_processes(instance.container_id()?).await;
            ai_tools::detect(&procs, &ai_tools::roots_of(&procs))
        }
        .boxed()
    }

    /// `docker exec` into the Instance's container. Custom env vars are
    /// already in the container's secret env file, which the shell loads.
    fn shell_command(
        &self,
        instance: &Instance,
        _cwd: Option<&Path>,
    ) -> SandboxResult<CommandBuilder> {
        let cid = instance.container_id().ok_or_else(|| {
            SandboxError::Unavailable(
                "Docker container is not running for this terminal. Try closing and reopening it."
                    .into(),
            )
        })?;
        let mut c = CommandBuilder::new("docker");
        // Load the instance's secrets (see docker::SANDBOX_ENV_FILE), then
        // become the Instance's shell.
        let start = instance.shell.sandbox_start_script(SANDBOX_ENV_FILE);
        c.args(["exec", "-it", cid, "/bin/sh", "-c", &start]);
        c.env("TERM", "xterm-256color");
        Ok(c)
    }

    /// Connects if needed (so starting Docker after the app is noticed).
    fn health(&self) -> BoxFuture<'_, SandboxResult<()>> {
        async move {
            self.runtime()
                .await?
                .ping()
                .await
                .map_err(|e| SandboxError::Unavailable(format!("{e:#}")))
        }
        .boxed()
    }
}

// ── Registry ───────────────────────────────────────────────────────────────

/// The adapter for each Sandbox Mode.
#[derive(Clone)]
pub struct Sandboxes {
    native: Arc<dyn Sandbox>,
    docker: Arc<dyn Sandbox>,
}

impl Sandboxes {
    pub fn new(native: Arc<dyn Sandbox>, docker: Arc<dyn Sandbox>) -> Self {
        Self { native, docker }
    }

    pub fn for_mode(&self, mode: SandboxMode) -> &dyn Sandbox {
        match mode {
            SandboxMode::Native => self.native.as_ref(),
            SandboxMode::Docker => self.docker.as_ref(),
        }
    }

    pub fn for_instance(&self, instance: &Instance) -> &dyn Sandbox {
        self.for_mode(instance.sandbox_mode)
    }
}

#[cfg(test)]
pub mod fake {
    //! A recording sandbox for tests that don't need Docker.
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    pub struct FakeSandbox {
        pub calls: Mutex<Vec<String>>,
        pub container: Option<String>,
        pub fail_provision: bool,
    }

    impl FakeSandbox {
        fn record(&self, call: String) {
            self.calls.lock().unwrap().push(call);
        }
        pub fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl Sandbox for FakeSandbox {
        fn provision<'a>(
            &'a self,
            req: ProvisionRequest<'a>,
        ) -> BoxFuture<'a, SandboxResult<Option<String>>> {
            async move {
                self.record(format!("provision {}", req.instance_id));
                if self.fail_provision {
                    return Err(SandboxError::Unavailable("fake unavailable".into()));
                }
                Ok(self.container.clone())
            }
            .boxed()
        }
        fn teardown<'a>(&'a self, i: &'a Instance) -> BoxFuture<'a, SandboxResult<()>> {
            async move {
                self.record(format!("teardown {}", i.id));
                Ok(())
            }
            .boxed()
        }
        fn suspend<'a>(&'a self, i: &'a Instance) -> BoxFuture<'a, SandboxResult<bool>> {
            async move {
                self.record(format!("suspend {}", i.id));
                Ok(true)
            }
            .boxed()
        }
        fn resume<'a>(&'a self, i: &'a Instance) -> BoxFuture<'a, SandboxResult<()>> {
            async move {
                self.record(format!("resume {}", i.id));
                Ok(())
            }
            .boxed()
        }
        fn stats<'a>(&'a self, i: &'a Instance, _pid: Option<u32>) -> BoxFuture<'a, ResourceStats> {
            async move {
                self.record(format!("stats {}", i.id));
                ResourceStats {
                    mem_used_mb: 1.0,
                    mem_limit_mb: 2.0,
                    cpu_percent: 3.0,
                    oom_kills: 0,
                }
            }
            .boxed()
        }
        fn shell_command(
            &self,
            i: &Instance,
            _cwd: Option<&Path>,
        ) -> SandboxResult<CommandBuilder> {
            self.record(format!("shell {}", i.id));
            let mut c = CommandBuilder::new("sleep");
            c.arg("30");
            Ok(c)
        }
        fn health(&self) -> BoxFuture<'_, SandboxResult<()>> {
            async move {
                if self.fail_provision {
                    return Err(SandboxError::Unavailable("fake unavailable".into()));
                }
                Ok(())
            }
            .boxed()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn instance(mode: SandboxMode, container: Option<&str>) -> Instance {
        Instance {
            id: "i".into(),
            project_id: "p".into(),
            sandbox_mode: mode,
            container_id: container.map(String::from),
            mem_limit: None,
            custom_env_vars: BTreeMap::from([("K".into(), "v".into())]),
            opened_at: 0.0,
            shell: Shell::Bash,
            own_shell_config: false,
            number: 1,
            name: None,
        }
    }

    #[test]
    fn docker_shell_execs_into_its_container() {
        let docker = DockerSandbox::new(Arc::new(RwLock::new(None)));
        let cmd = docker
            .shell_command(&instance(SandboxMode::Docker, Some("abc")), None)
            .unwrap();
        let argv: Vec<String> = cmd
            .get_argv()
            .iter()
            .map(|a| a.to_string_lossy().into())
            .collect();
        assert_eq!(&argv[..5], ["docker", "exec", "-it", "abc", "/bin/sh"]);
        assert!(argv[6].contains(SANDBOX_ENV_FILE));
    }

    #[test]
    fn docker_shell_without_container_is_an_error() {
        let docker = DockerSandbox::new(Arc::new(RwLock::new(None)));
        assert!(matches!(
            docker.shell_command(&instance(SandboxMode::Docker, None), None),
            Err(SandboxError::Unavailable(_))
        ));
    }

    #[test]
    fn native_shell_gets_custom_env() {
        let cmd = NativeSandbox::default()
            .shell_command(&instance(SandboxMode::Native, None), None)
            .unwrap();
        assert_eq!(
            cmd.get_env("K").map(|v| v.to_string_lossy().into_owned()),
            Some("v".into())
        );
    }

    #[tokio::test]
    async fn native_cannot_be_suspended() {
        let suspended = NativeSandbox::default()
            .suspend(&instance(SandboxMode::Native, None))
            .await
            .unwrap();
        assert!(!suspended);
    }
}
