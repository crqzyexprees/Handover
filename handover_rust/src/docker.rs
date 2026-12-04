use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;

use anyhow::{Context, Result};
use bollard::exec::{CreateExecOptions, StartExecResults};
use bollard::models::{
    ContainerCpuStats, ContainerCreateBody, ContainerStateStatusEnum, ContainerStatsResponse,
    HostConfig,
};
use bollard::query_parameters::{
    CreateContainerOptionsBuilder, ListContainersOptionsBuilder, RemoveContainerOptionsBuilder,
    StartContainerOptions, StatsOptionsBuilder,
};
use bollard::Docker;
use futures::StreamExt;
use tempfile::TempDir;

use crate::ai_tools::Proc;
use crate::model::{ResourceStats, Shell};

pub const INSTANCE_LABEL: &str = "handover.instance_id";
pub const BASE_IMAGE: &str = "handover-base:latest";
pub const SANDBOX_HOME: &str = "/home/sandbox";
pub const CONFIG_STAGING_DIR: &str = "/mnt/host-config";
pub const NANO_CPUS: i64 = 1_000_000_000;

pub const NSS_DIR_PREFIX: &str = "handover-nss-";

/// Which backend process made a container or temp folder, so starting
/// another backend cleans up only what a backend that is gone left behind.
pub const OWNER_LABEL: &str = "handover.backend_pid";
const OWNER_FILE: &str = "owner-pid";

/// Whether `pid` is another Handover backend that is still running.
fn other_backend_alive(pid: u32) -> bool {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
    if pid == std::process::id() {
        return false;
    }
    // Can't tell: leave its things alone.
    let Ok(mut sys) = System::new() else {
        return true;
    };
    let target = Pid::from_u32(pid);
    sys.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[target]),
        true,
        ProcessRefreshKind::nothing(),
    );
    sys.process(target)
        .is_some_and(|p| p.name().to_string_lossy().starts_with("handover-back"))
}

/// Left behind by a backend that is gone (or by one too old to say).
fn is_orphaned(owner: Option<u32>) -> bool {
    !owner.is_some_and(other_backend_alive)
}

const FORWARDED_API_KEYS: &[&str] = &["ANTHROPIC_API_KEY", "OPENAI_API_KEY"];

/// Where an instance's secret env file is mounted. API keys and custom env
/// vars go here (read-only, mode 0600 on the host) rather than into the
/// container's environment, where `docker inspect` would show them to
/// anyone who can talk to the Docker daemon. The shell sources it on start.
pub const SANDBOX_ENV_FILE: &str = "/run/handover/env";

fn is_env_name(k: &str) -> bool {
    let mut chars = k.chars();
    matches!(chars.next(), Some(c) if c == '_' || c.is_ascii_alphabetic())
        && chars.all(|c| c == '_' || c.is_ascii_alphanumeric())
}

/// `export K='v'` lines that bash can source; values are single-quoted.
fn env_file_contents<'a>(vars: impl IntoIterator<Item = (&'a str, &'a str)>) -> String {
    let mut out = String::new();
    for (k, v) in vars {
        if !is_env_name(k) {
            tracing::warn!("skipping env var with invalid name {k:?}");
            continue;
        }
        out.push_str(&format!("export {k}='{}'\n", v.replace('\'', r"'\''")));
    }
    out
}

// What a Docker Instance gets of the AI CLIs in the image: each one's login
// and skills, nothing else. History, sessions, transcripts, caches, logs and
// the CLIs' own program files stay on the host; whatever a CLI writes in the
// sandbox stays there and goes with the container.

/// Skill folders (host path under `~`, place in the sandbox home).
const SKILL_DIRS: &[(&str, &str)] = &[
    ("~/.claude/skills", ".claude/skills"),
    ("~/.codex/skills", ".codex/skills"),
    ("~/.cursor/skills", ".cursor/skills"),
    ("~/.cursor/skills-cursor", ".cursor/skills-cursor"),
];

/// Login files, copied whole.
const LOGIN_FILES: &[(&str, &str)] = &[
    ("~/.claude/.credentials.json", ".claude/.credentials.json"),
    ("~/.codex/auth.json", ".codex/auth.json"),
    ("~/.config/cursor/auth.json", ".config/cursor/auth.json"),
];

/// Settings files that also hold a CLI's account: only these keys are kept,
/// so per-project history and other state in the same file stay behind.
const LOGIN_FIELDS: &[(&str, &str, &[&str])] = &[
    (
        "~/.claude.json",
        ".claude.json",
        &[
            "oauthAccount",
            "userID",
            "hasCompletedOnboarding",
            "lastOnboardingVersion",
        ],
    ),
    (
        "~/.cursor/cli-config.json",
        ".cursor/cli-config.json",
        &["authInfo", "version"],
    ),
];

/// `json` reduced to `keys`; None when it isn't a JSON object.
fn login_fields(json: &str, keys: &[&str]) -> Option<String> {
    let serde_json::Value::Object(all) = serde_json::from_str(json).ok()? else {
        return None;
    };
    let kept: serde_json::Map<_, _> = all
        .into_iter()
        .filter(|(k, _)| keys.contains(&k.as_str()))
        .collect();
    serde_json::to_string_pretty(&kept).ok()
}

fn copy_config_cmd() -> String {
    // Copied skills and Shell Config can hold absolute symlinks into the host
    // home, which break under /home/sandbox: rewrite them to $HOME. Then
    // point ~/.local at the image-installed Claude (native installer layout).
    // Auth files from the host are copied into the ephemeral container only —
    // never baked into the image and never committed to git.
    format!(
        r#"if [ -d {CONFIG_STAGING_DIR} ]; then
  cp -a {CONFIG_STAGING_DIR}/. "$HOME/" 2>/dev/null || true
  find "$HOME" -type l 2>/dev/null | while IFS= read -r link; do
    target=$(readlink "$link" 2>/dev/null || true)
    case "$target" in
      /home/*/*)
        rest="${{target#/home/*/}}"
        ln -sfn "$HOME/$rest" "$link" 2>/dev/null || true
        ;;
    esac
  done
  chmod -R u+rwX "$HOME" 2>/dev/null || true
fi
# Without the user's own Shell Config, start from the image's clean defaults.
[ -e "$HOME/.zshrc" ] || cp /etc/handover/zshrc "$HOME/.zshrc" 2>/dev/null || true
[ -e "$HOME/.bashrc" ] || cp /etc/handover/bashrc "$HOME/.bashrc" 2>/dev/null || cp /etc/skel/.bashrc "$HOME/.bashrc" 2>/dev/null || true
[ -e "$HOME/.profile" ] || [ -e "$HOME/.bash_profile" ] || cp /etc/skel/.profile "$HOME/.profile" 2>/dev/null || true
# Claude native layout expects binaries under $HOME/.local (not only /usr/bin).
mkdir -p "$HOME/.local/bin" "$HOME/.local/share"
if [ -d /opt/claude ]; then
  ln -sfn /opt/claude "$HOME/.local/share/claude"
fi
if [ -x /usr/local/bin/claude ]; then
  ln -sfn /usr/local/bin/claude "$HOME/.local/bin/claude"
elif command -v claude >/dev/null 2>&1; then
  ln -sfn "$(command -v claude)" "$HOME/.local/bin/claude"
fi
true"#
    )
}

pub struct DockerRuntime {
    docker: Docker,
    _nss_dir: TempDir,
}

impl DockerRuntime {
    pub fn new() -> Result<Self> {
        let docker = Docker::connect_with_local_defaults().context("docker connect failed")?;
        let nss_dir = build_nss_files()?;
        Ok(Self {
            docker,
            _nss_dir: nss_dir,
        })
    }

    fn env_file_path(&self, instance_id: &str) -> PathBuf {
        self._nss_dir.path().join(format!("env-{instance_id}"))
    }

    /// Deletes an instance's secret env file (after its container is gone).
    pub fn forget_instance(&self, instance_id: &str) {
        let _ = std::fs::remove_file(self.env_file_path(instance_id));
        let _ = std::fs::remove_dir_all(self.login_dir_path(instance_id));
    }

    /// Where an instance's trimmed login files are written (owner-only).
    fn login_dir_path(&self, instance_id: &str) -> PathBuf {
        self._nss_dir.path().join(format!("login-{instance_id}"))
    }

    pub async fn ping(&self) -> Result<()> {
        self.docker.ping().await.context("docker ping failed")?;
        Ok(())
    }

    pub async fn start_container(
        &self,
        project_path: &str,
        instance_id: &str,
        mem_limit: &str,
        custom_env_vars: &BTreeMap<String, String>,
        // `Some(shell)`: also copy in the user's Shell Config for `shell`.
        own_shell_config: Option<Shell>,
    ) -> Result<String> {
        let uid = uzers::get_current_uid();
        let gid = uzers::get_current_gid();
        let mem_bytes = parse_mem_bytes(mem_limit);
        let nss_path = self._nss_dir.path();

        let env = vec![
            format!("HOME={SANDBOX_HOME}"),
            format!("PATH={SANDBOX_HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin"),
        ];

        // Runtime-only: API key values come from the host process environment.
        // Never write these into the image, Dockerfile, or git.
        let forwarded: Vec<(&str, String)> = FORWARDED_API_KEYS
            .iter()
            .filter_map(|&k| std::env::var(k).ok().map(|v| (k, v)))
            .filter(|(_, v)| !v.trim().is_empty())
            .collect();
        let secrets = env_file_contents(
            forwarded.iter().map(|(k, v)| (*k, v.as_str())).chain(
                custom_env_vars
                    .iter()
                    .map(|(k, v)| (k.as_str(), v.as_str())),
            ),
        );
        let env_file = self.env_file_path(instance_id);
        write_private_file(&env_file, &secrets)?;

        let mut binds = vec![
            format!("{project_path}:/workspace:rw,z"),
            format!("{}/passwd:/etc/passwd:ro,z", nss_path.display()),
            format!("{}/group:/etc/group:ro,z", nss_path.display()),
            format!("{}:{SANDBOX_ENV_FILE}:ro,z", env_file.display()),
        ];

        let shell_dirs = own_shell_config.map(Shell::config_dirs).unwrap_or(&[]);
        let shell_files = own_shell_config.map(Shell::config_files).unwrap_or(&[]);
        for (host, rel) in SKILL_DIRS.iter().chain(shell_dirs) {
            let expanded = expand_home(host);
            if expanded.is_dir() {
                binds.push(format!(
                    "{}:{}/{}:ro,z",
                    expanded.display(),
                    CONFIG_STAGING_DIR,
                    rel
                ));
            }
        }
        let login_dir = self.login_dir_path(instance_id);
        for (i, (host, rel, keys)) in LOGIN_FIELDS.iter().enumerate() {
            let Some(trimmed) = std::fs::read_to_string(expand_home(host))
                .ok()
                .and_then(|json| login_fields(&json, keys))
            else {
                continue;
            };
            std::fs::create_dir_all(&login_dir)?;
            let path = login_dir.join(format!("{i}.json"));
            write_private_file(&path, &trimmed)?;
            binds.push(format!(
                "{}:{}/{}:ro,z",
                path.display(),
                CONFIG_STAGING_DIR,
                rel
            ));
        }
        for (host, rel) in LOGIN_FILES.iter().chain(shell_files) {
            let expanded = expand_home(host);
            if expanded.is_file() {
                binds.push(format!(
                    "{}:{}/{}:ro,z",
                    expanded.display(),
                    CONFIG_STAGING_DIR,
                    rel
                ));
            }
        }

        let mut labels = HashMap::new();
        labels.insert(INSTANCE_LABEL.to_string(), instance_id.to_string());
        labels.insert(OWNER_LABEL.to_string(), std::process::id().to_string());

        let host_config = HostConfig {
            binds: Some(binds),
            memory: Some(mem_bytes),
            memory_swap: Some(mem_bytes),
            nano_cpus: Some(NANO_CPUS),
            extra_hosts: Some(vec!["host.docker.internal:host-gateway".into()]),
            ..Default::default()
        };

        let config = ContainerCreateBody {
            image: Some(BASE_IMAGE.to_string()),
            cmd: Some(vec!["/bin/bash".into()]),
            tty: Some(true),
            open_stdin: Some(true),
            user: Some(format!("{uid}:{gid}")),
            working_dir: Some("/workspace".into()),
            env: Some(env),
            labels: Some(labels),
            host_config: Some(host_config),
            ..Default::default()
        };

        let name = format!("handover-{instance_id}");
        let create = match self
            .docker
            .create_container(
                Some(CreateContainerOptionsBuilder::default().name(&name).build()),
                config,
            )
            .await
        {
            Ok(c) => c,
            Err(e) => {
                self.forget_instance(instance_id);
                return Err(e.into());
            }
        };

        let id = create.id;
        // Never leave a created-but-unstarted container behind.
        if let Err(e) = self
            .docker
            .start_container(&id, None::<StartContainerOptions>)
            .await
        {
            let _ = self.stop_container(&id).await;
            self.forget_instance(instance_id);
            return Err(e).context("failed to start sandbox container");
        }

        let exec = self
            .docker
            .create_exec(
                &id,
                CreateExecOptions {
                    cmd: Some(vec!["/bin/bash".into(), "-c".into(), copy_config_cmd()]),
                    attach_stdout: Some(true),
                    attach_stderr: Some(true),
                    user: Some(format!("{uid}:{gid}")),
                    env: Some(vec![format!("HOME={SANDBOX_HOME}")]),
                    ..Default::default()
                },
            )
            .await?;

        if let StartExecResults::Attached { mut output, .. } =
            self.docker.start_exec(&exec.id, None).await?
        {
            while output.next().await.is_some() {}
        }

        Ok(id)
    }

    pub async fn stop_container(&self, container_id: &str) -> Result<()> {
        self.docker
            .remove_container(
                container_id,
                Some(RemoveContainerOptionsBuilder::default().force(true).build()),
            )
            .await
            .with_context(|| format!("failed to remove container {container_id}"))?;
        Ok(())
    }

    /// Freezes the container; already paused counts as success.
    pub async fn pause_container(&self, container_id: &str) -> Result<()> {
        if self.docker.pause_container(container_id).await.is_ok()
            || self.is_paused(container_id).await == Some(true)
        {
            return Ok(());
        }
        anyhow::bail!("failed to pause container {container_id}")
    }

    /// Unfreezes the container; running and not paused counts as success
    /// (e.g. it was opened while its Project was being suspended).
    pub async fn resume_container(&self, container_id: &str) -> Result<()> {
        match self.docker.unpause_container(container_id).await {
            Ok(()) => Ok(()),
            // Docker answers 500 "is not paused" here, so ask directly.
            Err(_) if self.is_paused(container_id).await == Some(false) => Ok(()),
            Err(e) => Err(e).with_context(|| format!("failed to resume container {container_id}")),
        }
    }

    /// Whether the container is paused; `None` if it can't be inspected.
    async fn is_paused(&self, container_id: &str) -> Option<bool> {
        self.docker
            .inspect_container(container_id, None)
            .await
            .ok()?
            .state?
            .paused
    }

    /// Every process in the container, as `docker top` lists them (host
    /// pids, so parents outside the container show as missing). Empty if
    /// it can't be listed.
    pub async fn container_processes(&self, container_id: &str) -> Vec<Proc> {
        let options = bollard::query_parameters::TopOptions {
            ps_args: "-eo pid,ppid,args".to_string(),
        };
        let Ok(top) = self.docker.top_processes(container_id, Some(options)).await else {
            return Vec::new();
        };
        let titles = top.titles.unwrap_or_default();
        let column = |name: &str| titles.iter().position(|t| t.eq_ignore_ascii_case(name));
        let (Some(pid), Some(ppid), Some(args)) = (
            column("PID"),
            column("PPID"),
            column("COMMAND").or_else(|| column("ARGS")),
        ) else {
            return Vec::new();
        };
        top.processes
            .unwrap_or_default()
            .into_iter()
            .filter_map(|row| {
                Some(Proc {
                    pid: row.get(pid)?.trim().parse().ok()?,
                    ppid: row.get(ppid).and_then(|p| p.trim().parse().ok()),
                    argv: row
                        .get(args)?
                        .split_whitespace()
                        .map(String::from)
                        .collect(),
                })
            })
            .collect()
    }

    pub async fn get_container_stats(&self, container_id: &str) -> ResourceStats {
        let zeros = ResourceStats::default();

        let inspect = match self.docker.inspect_container(container_id, None).await {
            Ok(i) => i,
            Err(_) => return zeros,
        };
        let oom_kills = inspect
            .id
            .as_deref()
            .and_then(cgroup_oom_kills)
            .unwrap_or_else(|| {
                // Docker only says whether it has happened at all.
                let killed = inspect.state.as_ref().and_then(|s| s.oom_killed);
                u64::from(killed == Some(true))
            });
        if inspect.state.and_then(|s| s.status) != Some(ContainerStateStatusEnum::RUNNING) {
            return ResourceStats { oom_kills, ..zeros };
        }

        // Not one-shot: Docker then samples twice, about a second apart, so
        // `precpu_stats` is a real earlier sample and the CPU % is current
        // use, not the average since the container started.
        let mut stream = self.docker.stats(
            container_id,
            Some(
                StatsOptionsBuilder::default()
                    .stream(false)
                    .one_shot(false)
                    .build(),
            ),
        );
        let stats = match stream.next().await {
            Some(Ok(s)) => s,
            _ => return ResourceStats { oom_kills, ..zeros },
        };

        ResourceStats {
            mem_used_mb: mem_used_mb(&stats),
            mem_limit_mb: mem_limit_mb(&stats),
            cpu_percent: cpu_percent(&stats),
            oom_kills,
        }
    }

    pub async fn cleanup_orphans(&self) -> usize {
        let mut filters: HashMap<String, Vec<String>> = HashMap::new();
        filters.insert("label".to_string(), vec![INSTANCE_LABEL.to_string()]);
        let list = self
            .docker
            .list_containers(Some(
                ListContainersOptionsBuilder::default()
                    .all(true)
                    .filters(&filters)
                    .build(),
            ))
            .await
            .unwrap_or_default();
        let orphans: Vec<_> = list
            .into_iter()
            .filter(|c| {
                let owner = c.labels.as_ref().and_then(|l| l.get(OWNER_LABEL));
                is_orphaned(owner.and_then(|v| v.parse().ok()))
            })
            .collect();
        let count = orphans.len();
        for c in orphans {
            if let Some(id) = c.id {
                let _ = self
                    .docker
                    .remove_container(
                        &id,
                        Some(RemoveContainerOptionsBuilder::default().force(true).build()),
                    )
                    .await;
            }
        }
        count
    }

    pub async fn cleanup_nss_temp_dirs(&self) -> usize {
        let current = self._nss_dir.path().to_path_buf();
        let temp_dir = std::env::temp_dir();
        let entries = match std::fs::read_dir(temp_dir) {
            Ok(entries) => entries,
            Err(_) => return 0,
        };

        let mut removed = 0;
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !name.starts_with(NSS_DIR_PREFIX) || path == current || !path.is_dir() {
                continue;
            }
            let owner = std::fs::read_to_string(path.join(OWNER_FILE))
                .ok()
                .and_then(|s| s.trim().parse().ok());
            if !is_orphaned(owner) {
                continue;
            }
            if std::fs::remove_dir_all(path).is_ok() {
                removed += 1;
            }
        }
        removed
    }
}

fn expand_home(path: &str) -> PathBuf {
    if let Some(rest) = path.strip_prefix("~/") {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join(rest);
        }
    }
    PathBuf::from(path)
}

/// How many processes the kernel killed in the container's cgroup for
/// exceeding its memory limit (cgroup v2, systemd or cgroupfs layout).
fn cgroup_oom_kills(full_id: &str) -> Option<u64> {
    [
        format!("/sys/fs/cgroup/system.slice/docker-{full_id}.scope/memory.events"),
        format!("/sys/fs/cgroup/docker/{full_id}/memory.events"),
    ]
    .iter()
    .find_map(|path| std::fs::read_to_string(path).ok())
    .and_then(|events| parse_oom_kills(&events))
}

fn parse_oom_kills(memory_events: &str) -> Option<u64> {
    memory_events
        .lines()
        .find_map(|line| line.strip_prefix("oom_kill "))
        .and_then(|n| n.trim().parse().ok())
}

fn parse_mem_bytes(mem_limit: &str) -> i64 {
    let s = mem_limit.trim().to_lowercase();
    if let Some(num) = s.strip_suffix('g') {
        return (num.parse::<f64>().unwrap_or(2.0) * 1024.0 * 1024.0 * 1024.0) as i64;
    }
    if let Some(num) = s.strip_suffix('m') {
        return (num.parse::<f64>().unwrap_or(512.0) * 1024.0 * 1024.0) as i64;
    }
    2 * 1024 * 1024 * 1024
}

/// Writes a file only the current user can read.
fn write_private_file(path: &std::path::Path, contents: &str) -> Result<()> {
    use std::io::Write;
    #[cfg(unix)]
    use std::os::unix::fs::OpenOptionsExt;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    opts.mode(0o600);
    let mut f = opts
        .open(path)
        .with_context(|| format!("failed to create {}", path.display()))?;
    f.write_all(contents.as_bytes())?;
    Ok(())
}

fn build_nss_files() -> Result<TempDir> {
    let dir = tempfile::Builder::new()
        .prefix(NSS_DIR_PREFIX)
        .tempdir()
        .context("tempdir failed")?;
    let uid = uzers::get_current_uid();
    let gid = uzers::get_current_gid();
    let user = uzers::get_current_username()
        .map(|u| u.to_string_lossy().into_owned())
        .unwrap_or_else(|| "sandbox".into());

    let passwd = format!(
        "root:x:0:0:root:/root:/bin/bash\n{user}:x:{uid}:{gid}:{user}:{SANDBOX_HOME}:/bin/bash\n"
    );
    let group = if gid != 0 {
        format!("root:x:0:\n{user}:x:{gid}:\n")
    } else {
        "root:x:0:\n".to_string()
    };

    std::fs::write(dir.path().join("passwd"), passwd)?;
    std::fs::write(dir.path().join("group"), group)?;
    std::fs::write(dir.path().join(OWNER_FILE), std::process::id().to_string())?;
    Ok(dir)
}

fn cpu_percent(stats: &ContainerStatsResponse) -> f64 {
    let (Some(cpu), Some(precpu)) = (&stats.cpu_stats, &stats.precpu_stats) else {
        return 0.0;
    };
    let total = |c: &ContainerCpuStats| {
        c.cpu_usage
            .as_ref()
            .and_then(|u| u.total_usage)
            .unwrap_or(0)
    };
    let cpu_delta = total(cpu).saturating_sub(total(precpu));
    let system_delta = cpu
        .system_cpu_usage
        .unwrap_or(0)
        .saturating_sub(precpu.system_cpu_usage.unwrap_or(0));
    if cpu_delta == 0 || system_delta == 0 {
        return 0.0;
    }
    let online_cpus = cpu
        .online_cpus
        .map(u64::from)
        .or_else(|| {
            cpu.cpu_usage
                .as_ref()
                .and_then(|u| u.percpu_usage.as_ref())
                .map(|p| p.len() as u64)
        })
        .unwrap_or(1) as f64;
    ((cpu_delta as f64 / system_delta as f64) * online_cpus * 100.0 * 10.0).round() / 10.0
}

fn mem_used_mb(stats: &ContainerStatsResponse) -> f64 {
    let Some(mem) = &stats.memory_stats else {
        return 0.0;
    };
    let usage = mem.usage.unwrap_or(0) as i64;
    // Same rule as the docker CLI: cgroup v1 reports total_inactive_file,
    // cgroup v2 reports inactive_file.
    let cache = mem
        .stats
        .as_ref()
        .and_then(|s| {
            s.get("total_inactive_file")
                .or_else(|| s.get("inactive_file"))
        })
        .copied()
        .unwrap_or(0) as i64;
    ((usage - cache).max(0) as f64 / (1024.0 * 1024.0) * 10.0).round() / 10.0
}

fn mem_limit_mb(stats: &ContainerStatsResponse) -> f64 {
    let limit = stats
        .memory_stats
        .as_ref()
        .and_then(|m| m.limit)
        .unwrap_or(0) as f64;
    (limit / (1024.0 * 1024.0) * 10.0).round() / 10.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_mem_bytes_supports_gigabytes_and_megabytes() {
        assert_eq!(parse_mem_bytes("2g"), 2 * 1024 * 1024 * 1024);
        assert_eq!(parse_mem_bytes("512m"), 512 * 1024 * 1024);
        assert_eq!(
            parse_mem_bytes("1.5g"),
            (1.5 * 1024.0 * 1024.0 * 1024.0) as i64
        );
    }

    #[test]
    fn login_fields_keep_the_account_and_drop_history() {
        let host = r#"{"oauthAccount":{"emailAddress":"a@b"},"userID":"u",
            "projects":{"/home/me/secret":{"history":["prompt"]}},"tipsHistory":{}}"#;
        let kept: serde_json::Value =
            serde_json::from_str(&login_fields(host, &["oauthAccount", "userID"]).unwrap())
                .unwrap();
        assert_eq!(
            kept,
            serde_json::json!({ "oauthAccount": { "emailAddress": "a@b" }, "userID": "u" })
        );
        assert_eq!(login_fields("[1, 2]", &["x"]), None);
        assert_eq!(login_fields("not json", &["x"]), None);
    }

    #[test]
    fn only_what_a_gone_backend_left_is_orphaned() {
        assert!(is_orphaned(None), "made by a version that didn't say");
        assert!(
            is_orphaned(Some(std::process::id())),
            "this process isn't a backend"
        );
        assert!(is_orphaned(Some(u32::MAX - 1)), "no such process");
    }

    #[test]
    fn oom_kills_come_from_memory_events() {
        let events = "low 0\nhigh 0\nmax 633\noom 1\noom_kill 2\noom_group_kill 0\n";
        assert_eq!(parse_oom_kills(events), Some(2));
        assert_eq!(parse_oom_kills("low 0\n"), None);
    }

    #[test]
    fn parse_mem_bytes_falls_back_for_invalid_values() {
        assert_eq!(parse_mem_bytes("bad"), 2 * 1024 * 1024 * 1024);
        assert_eq!(parse_mem_bytes(""), 2 * 1024 * 1024 * 1024);
    }
}

#[cfg(test)]
mod env_file_tests {
    use super::*;

    #[test]
    fn env_file_quotes_values_and_skips_bad_names() {
        let out = env_file_contents([("A_KEY", "it's $HOME"), ("bad-name", "x"), ("B", "")]);
        assert_eq!(out, "export A_KEY='it'\\''s $HOME'\nexport B=''\n");
    }

    #[test]
    fn env_file_round_trips_through_bash() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("env");
        let tricky = "a'b\"c $(touch /nope) `x` \\ \n line2";
        write_private_file(&path, &env_file_contents([("K", tricky)])).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let out = std::process::Command::new("bash")
            .args(["-c", &format!(". {}; printf %s \"$K\"", path.display())])
            .output()
            .unwrap();
        assert_eq!(String::from_utf8(out.stdout).unwrap(), tricky);
    }
}

#[cfg(test)]
mod pause_tests {
    use super::*;

    /// Needs Docker and the sandbox image: `cargo test -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn pause_and_resume_are_idempotent() {
        let rt = DockerRuntime::new().unwrap();
        let out = std::process::Command::new("docker")
            .args(["run", "-d", "--rm", "handover-base:latest", "sleep", "60"])
            .output()
            .unwrap();
        let cid = String::from_utf8(out.stdout).unwrap().trim().to_string();
        rt.resume_container(&cid).await.unwrap(); // not paused yet
        rt.pause_container(&cid).await.unwrap();
        rt.pause_container(&cid).await.unwrap(); // already paused
        rt.resume_container(&cid).await.unwrap();
        rt.resume_container(&cid).await.unwrap(); // already resumed
        let _ = std::process::Command::new("docker")
            .args(["rm", "-f", &cid])
            .output();
    }
}
