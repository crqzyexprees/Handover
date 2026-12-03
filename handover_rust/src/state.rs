//! `state.json`: what the backend keeps between runs (Projects, their
//! config and recency, app settings). Instances are never saved.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use anyhow::Context;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::fs;
use tracing::warn;

use crate::model::{Project, ProjectConfig};

pub const GOVERNOR_INTERVAL_SECS: u64 = 15;
pub const RAM_SUSPEND_THRESHOLD: f32 = 85.0;
pub const RAM_EMERGENCY_THRESHOLD: f32 = 95.0;

/// The saved state, typed.
#[derive(Debug, Clone, PartialEq)]
pub struct Snapshot {
    pub projects: HashMap<String, Project>,
    pub configs: HashMap<String, ProjectConfig>,
    pub last_active: HashMap<String, f64>,
    pub app_config: Value,
}

impl Default for Snapshot {
    fn default() -> Self {
        Self {
            projects: HashMap::new(),
            configs: HashMap::new(),
            last_active: HashMap::new(),
            app_config: default_app_config(),
        }
    }
}

fn default_app_config() -> Value {
    json!({})
}

/// App settings older versions saved that nothing reads; dropped on load.
/// (`container_mem_limit` looked like a global Memory Limit, which is
/// per Project.)
const RETIRED_APP_SETTINGS: &[&str] =
    &["clis_enabled", "auto_suspend_delay", "container_mem_limit"];

fn without_retired_settings(mut app_config: Value) -> Value {
    match app_config.as_object_mut() {
        Some(map) => {
            for key in RETIRED_APP_SETTINGS {
                map.remove(*key);
            }
            app_config
        }
        None => default_app_config(),
    }
}

/// On disk, entries stay untyped so one malformed project can be skipped
/// instead of making the whole file unreadable.
#[derive(Debug, Default, Deserialize, Serialize)]
struct OnDisk {
    #[serde(default)]
    projects: HashMap<String, Value>,
    #[serde(default)]
    project_configs: HashMap<String, Value>,
    #[serde(default)]
    project_last_active: HashMap<String, f64>,
    #[serde(default)]
    app_config: Option<Value>,
}

/// Where `state.json` lives by default.
pub fn default_path() -> PathBuf {
    if let Ok(path) = std::env::var("HANDOVER_STATE_PATH") {
        return PathBuf::from(path);
    }
    if let Ok(data_home) = std::env::var("XDG_DATA_HOME") {
        return PathBuf::from(data_home).join("handover/state.json");
    }
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home).join(".local/share/handover/state.json");
    }
    PathBuf::from(".handover/state.json")
}

/// Reads saved state; a missing file is an empty state.
pub async fn load(path: &Path) -> anyhow::Result<Snapshot> {
    if !fs::try_exists(path).await.unwrap_or(false) {
        return Ok(Snapshot::default());
    }
    let content = fs::read_to_string(path)
        .await
        .with_context(|| format!("failed to read {}", path.display()))?;
    let disk: OnDisk = serde_json::from_str(&content)
        .with_context(|| format!("failed to parse {}", path.display()))?;
    Ok(Snapshot {
        projects: typed_entries(disk.projects, "project"),
        configs: typed_entries(disk.project_configs, "project config"),
        last_active: disk.project_last_active,
        app_config: disk
            .app_config
            .map(without_retired_settings)
            .unwrap_or_else(default_app_config),
    })
}

pub async fn save(path: &Path, snapshot: &Snapshot) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .await
            .with_context(|| format!("failed to create {}", parent.display()))?;
    }
    let disk = OnDisk {
        projects: untyped_entries(&snapshot.projects),
        project_configs: untyped_entries(&snapshot.configs),
        project_last_active: snapshot.last_active.clone(),
        app_config: Some(snapshot.app_config.clone()),
    };
    // Write then rename, so a crash mid-write never truncates the file.
    let tmp = path.with_extension("json.tmp");
    write_private(&tmp, serde_json::to_string_pretty(&disk)?.as_bytes())
        .await
        .with_context(|| format!("failed to write {}", tmp.display()))?;
    fs::rename(&tmp, path)
        .await
        .with_context(|| format!("failed to replace {}", path.display()))?;
    Ok(())
}

/// Writes a file only the current user can read: Project settings can hold
/// secrets (`custom_env_vars`).
async fn write_private(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    use tokio::io::AsyncWriteExt;
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    opts.mode(0o600);
    let mut file = opts.open(path).await?;
    // `mode` applies only on create; a leftover temp file keeps its own.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))
            .await?;
    }
    file.write_all(contents).await?;
    file.flush().await
}

/// Wall-clock Unix seconds, for timestamps that are saved or shown
/// (`last_active`, `opened_at`). Not for measuring durations: the clock can
/// jump (NTP, suspend, manual changes).
pub fn unix_secs() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

fn typed_entries<T: serde::de::DeserializeOwned>(
    raw: HashMap<String, Value>,
    what: &str,
) -> HashMap<String, T> {
    raw.into_iter()
        .filter_map(|(id, v)| match serde_json::from_value(v) {
            Ok(t) => Some((id, t)),
            Err(e) => {
                warn!("[state] skipping unreadable {what} {id}: {e}");
                None
            }
        })
        .collect()
}

fn untyped_entries<T: Serialize>(map: &HashMap<String, T>) -> HashMap<String, Value> {
    map.iter()
        .filter_map(|(id, t)| serde_json::to_value(t).ok().map(|v| (id.clone(), v)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn malformed_project_is_skipped_not_fatal() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        std::fs::write(
            &path,
            r#"{"projects":{"good":{"id":"good","path":"/tmp/g"},"bad":{"id":3}}}"#,
        )
        .unwrap();
        let snapshot = load(&path).await.unwrap();
        assert!(snapshot.projects.contains_key("good"));
        assert!(!snapshot.projects.contains_key("bad"));
    }

    #[tokio::test]
    async fn snapshot_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        let mut snapshot = Snapshot::default();
        snapshot.projects.insert(
            "project-1".into(),
            Project {
                id: "project-1".into(),
                path: "/tmp/project".into(),
                name: "project".into(),
                state: Default::default(),
            },
        );
        snapshot.configs.insert(
            "project-1".into(),
            ProjectConfig::defaults_for("/tmp/project"),
        );
        snapshot.last_active.insert("project-1".into(), 42.0);
        save(&path, &snapshot).await.unwrap();
        assert_eq!(load(&path).await.unwrap(), snapshot);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn saved_state_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        // A leftover temp file from a crash, readable by everyone.
        std::fs::write(path.with_extension("json.tmp"), "{}").unwrap();
        std::fs::set_permissions(
            path.with_extension("json.tmp"),
            std::fs::Permissions::from_mode(0o644),
        )
        .unwrap();
        save(&path, &Snapshot::default()).await.unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[tokio::test]
    async fn missing_file_is_empty_state() {
        let dir = tempfile::tempdir().unwrap();
        let snapshot = load(&dir.path().join("none.json")).await.unwrap();
        assert!(snapshot.projects.is_empty());
        assert_eq!(snapshot.app_config, json!({}));
    }

    #[tokio::test]
    async fn retired_app_settings_are_dropped_and_others_kept() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        let old = json!({ "app_config": {
            "clis_enabled": ["claude"], "auto_suspend_delay": 300,
            "container_mem_limit": "2g", "terminal": { "shell": "zsh" },
        }});
        fs::write(&path, old.to_string()).await.unwrap();
        let snapshot = load(&path).await.unwrap();
        assert_eq!(
            snapshot.app_config,
            json!({ "terminal": { "shell": "zsh" } })
        );
    }
}
