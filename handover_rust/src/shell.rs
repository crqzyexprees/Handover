//! Shell and Terminal Preferences (see GLOSSARY.md): which program an
//! Instance's terminal runs, and whether Docker Instances use the user's own
//! Shell Config.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Shell {
    #[default]
    Bash,
    Zsh,
}

impl Shell {
    pub fn name(self) -> &'static str {
        match self {
            Self::Bash => "bash",
            Self::Zsh => "zsh",
        }
    }

    /// The Shell a program path names (`/usr/bin/zsh` is zsh), if either.
    pub fn from_program(path: &Path) -> Option<Self> {
        match path.file_name()?.to_str()? {
            "bash" => Some(Self::Bash),
            "zsh" => Some(Self::Zsh),
            _ => None,
        }
    }

    /// The shell's executable on this computer, if installed. Also looks in
    /// the usual system folders: a desktop launch can have a minimal PATH.
    pub fn find_on_host(self) -> Option<PathBuf> {
        find_on_path(self.name(), std::env::var_os("PATH").as_deref())
            .or_else(|| find_on_path(self.name(), Some(STANDARD_DIRS.as_ref())))
    }

    /// The user's Shell Config for this shell: host path (under `~`) and
    /// where it goes in the sandbox home. Copied into a Docker Instance only
    /// when the user turned that on.
    pub fn config_files(self) -> &'static [(&'static str, &'static str)] {
        match self {
            Self::Bash => &[
                ("~/.bashrc", ".bashrc"),
                ("~/.bash_profile", ".bash_profile"),
                ("~/.bash_aliases", ".bash_aliases"),
                ("~/.profile", ".profile"),
                ("~/.config/starship.toml", ".config/starship.toml"),
            ],
            Self::Zsh => &[
                ("~/.zshenv", ".zshenv"),
                ("~/.zprofile", ".zprofile"),
                ("~/.zshrc", ".zshrc"),
                ("~/.zlogin", ".zlogin"),
                ("~/.p10k.zsh", ".p10k.zsh"),
                ("~/.config/starship.toml", ".config/starship.toml"),
            ],
        }
    }

    /// Directories of the user's Shell Config (plugin managers and plugins).
    pub fn config_dirs(self) -> &'static [(&'static str, &'static str)] {
        match self {
            Self::Bash => &[
                ("~/.bash_it", ".bash_it"),
                ("~/.oh-my-bash", ".oh-my-bash"),
                ATUIN_SETTINGS,
            ],
            Self::Zsh => &[
                ATUIN_SETTINGS,
                ("~/.oh-my-zsh", ".oh-my-zsh"),
                ("~/.zsh", ".zsh"),
                ("~/.zinit", ".zinit"),
                ("~/.antidote", ".antidote"),
                ("~/.config/zsh", ".config/zsh"),
            ],
        }
    }

    /// The script a Docker Instance's terminal runs: load the Instance's
    /// secrets, then become the shell (falling back to bash, with a hint,
    /// on a sandbox image built before zsh was added).
    pub fn sandbox_start_script(self, env_file: &str) -> String {
        let load = format!(". {env_file} 2>/dev/null");
        match self {
            Self::Bash => format!("{load}; export SHELL=/bin/bash; exec /bin/bash -l"),
            Self::Zsh => format!(
                "{load}; if [ -x /bin/zsh ]; then \
                 export SHELL=/bin/zsh DISABLE_AUTO_UPDATE=true ZSH_DISABLE_COMPFIX=true; \
                 exec /bin/zsh -l; fi; \
                 echo 'zsh is not in the sandbox image yet. Rebuild it (npm run build:docker-base); using bash for now.'; \
                 export SHELL=/bin/bash; exec /bin/bash -l"
            ),
        }
    }
}

const STANDARD_DIRS: &str = "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin";

/// atuin's settings only: its history database (`~/.local/share/atuin`,
/// every command ever run) and sync key are never part of a Shell Config.
const ATUIN_SETTINGS: (&str, &str) = ("~/.config/atuin", ".config/atuin");

/// The Default Shell Setup for zsh (the sandbox image ships the same file).
pub const DEFAULT_ZSHRC: &str = include_str!("../../handover/docker/zshrc");

/// zsh's own rule: the user has a zsh setup when `ZDOTDIR` is set or any
/// of its startup files exists in their home.
pub fn has_zsh_setup(home: &Path, zdotdir: Option<&std::ffi::OsStr>) -> bool {
    zdotdir.is_some_and(|d| !d.is_empty())
        || [".zshenv", ".zprofile", ".zshrc", ".zlogin"]
            .iter()
            .any(|f| home.join(f).exists())
}

/// Writes the Default Shell Setup for native zsh under `data_dir` (never
/// the user's home) and returns the folder to use as `ZDOTDIR`. History
/// still goes to `~/.zsh_history`, so it carries over to a setup of the
/// user's own.
pub fn native_default_zdotdir(data_dir: &Path) -> std::io::Result<PathBuf> {
    let dir = data_dir.join("default-shell/zsh");
    std::fs::create_dir_all(&dir)?;
    let files = [
        (
            ".zshenv",
            "# Handover's Default Shell Setup sets up completion itself.\nskip_global_compinit=1\n"
                .to_string(),
        ),
        (
            ".zshrc",
            format!(
                "# Written by Handover: its default zsh setup, used because you have none.\n\
                 print -P \"%F{{244}}Using Handover's default zsh setup. Create ~/.zshrc to use your own.%f\"\n\
                 HANDOVER_ZCOMPDUMP=\"$ZDOTDIR/.zcompdump\"\n\
                 # Shells started from here read the user's own files again.\n\
                 unset ZDOTDIR\n\
                 source {:?}\n",
                dir.join("default.zsh")
            ),
        ),
        ("default.zsh", DEFAULT_ZSHRC.to_string()),
    ];
    for (name, content) in files {
        let path = dir.join(name);
        if std::fs::read_to_string(&path).ok().as_deref() != Some(content.as_str()) {
            std::fs::write(&path, content)?;
        }
    }
    Ok(dir)
}

fn find_on_path(name: &str, path: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    std::env::split_paths(path?)
        .map(|dir| dir.join(name))
        .find(|candidate| is_executable(candidate))
}

fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

/// A user's own choices for new Instances, kept in the app's settings and
/// never in (team-shared) Project Settings.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct TerminalPreferences {
    pub shell: Shell,
    /// False while `shell` is just the login shell, not a pick.
    pub shell_chosen: bool,
    /// Copy the user's Shell Config into Docker Instances. Off by default:
    /// anything in those files (e.g. exported API keys) becomes readable
    /// inside the sandbox.
    pub docker_shell_config: bool,
}

/// What a user changed; a missing field keeps what was there. A Shell is
/// saved only when the user picks one.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PreferencesUpdate {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<Shell>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub docker_shell_config: Option<bool>,
}

/// Key under which the preferences live in the app's settings.
pub const PREFERENCES_KEY: &str = "terminal";

impl TerminalPreferences {
    /// The user's login shell when it is bash or zsh (so a bash user gets
    /// bash even with zsh installed), otherwise bash; own config off.
    /// Read fresh each time, so it follows a `chsh` until the user picks.
    pub fn defaults() -> Self {
        Self {
            shell: default_shell(login_shell().as_deref()),
            shell_chosen: false,
            docker_shell_config: false,
        }
    }

    /// The saved preferences after `update`, as stored in the app's settings.
    pub fn merged_saved(app_config: &Value, update: PreferencesUpdate) -> Value {
        let mut saved = app_config
            .get(PREFERENCES_KEY)
            .and_then(|v| serde_json::from_value::<PreferencesUpdate>(v.clone()).ok())
            .unwrap_or_default();
        if update.shell.is_some() {
            saved.shell = update.shell;
        }
        if update.docker_shell_config.is_some() {
            saved.docker_shell_config = update.docker_shell_config;
        }
        serde_json::to_value(saved).unwrap_or(Value::Null)
    }

    /// Reads the saved preferences from the app's settings, falling back to
    /// [`defaults`](Self::defaults) for anything missing or unreadable.
    pub fn from_app_config(app_config: &Value) -> Self {
        let mut prefs = Self::defaults();
        let Some(saved) = app_config.get(PREFERENCES_KEY) else {
            return prefs;
        };
        if let Some(shell) = saved
            .get("shell")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
        {
            prefs.shell = shell;
            prefs.shell_chosen = true;
        }
        if let Some(on) = saved.get("docker_shell_config").and_then(Value::as_bool) {
            prefs.docker_shell_config = on;
        }
        prefs
    }
}

/// The login shell from the user database (desktop launches don't always
/// pass `$SHELL`), falling back to `$SHELL`.
fn login_shell() -> Option<PathBuf> {
    use uzers::os::unix::UserExt;
    uzers::get_user_by_uid(uzers::get_current_uid())
        .map(|u| u.shell().to_path_buf())
        .or_else(|| std::env::var_os("SHELL").map(PathBuf::from))
}

fn default_shell(login: Option<&Path>) -> Shell {
    login
        .and_then(Shell::from_program)
        .filter(|s| s.find_on_host().is_some())
        .unwrap_or(Shell::Bash)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn finds_executables_on_a_path() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("zsh");
        std::fs::write(&exe, "#!/bin/sh\n").unwrap();
        let path = std::env::join_paths([dir.path()]).unwrap();
        assert_eq!(find_on_path("zsh", Some(&path)), None, "not executable yet");
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(find_on_path("zsh", Some(&path)), Some(exe));
        assert_eq!(find_on_path("fish", Some(&path)), None);
    }

    #[test]
    fn saved_preferences_win_and_bad_values_fall_back() {
        let saved = json!({ "terminal": { "shell": "bash", "docker_shell_config": true } });
        let prefs = TerminalPreferences::from_app_config(&saved);
        assert_eq!(prefs.shell, Shell::Bash);
        assert!(prefs.shell_chosen);
        assert!(prefs.docker_shell_config);

        let odd = json!({ "terminal": { "shell": "fish" } });
        let prefs = TerminalPreferences::from_app_config(&odd);
        assert_eq!(prefs.shell, TerminalPreferences::defaults().shell);
        assert!(!prefs.shell_chosen, "an unreadable shell is no pick");
        assert!(
            !prefs.docker_shell_config,
            "own config is off unless turned on"
        );
    }

    #[test]
    fn only_a_pick_saves_the_shell() {
        let only_config = PreferencesUpdate {
            docker_shell_config: Some(true),
            ..Default::default()
        };
        let saved = TerminalPreferences::merged_saved(&json!({}), only_config);
        assert_eq!(saved, json!({ "docker_shell_config": true }));

        let pick = PreferencesUpdate {
            shell: Some(Shell::Zsh),
            ..Default::default()
        };
        let app = json!({ "terminal": saved });
        let saved = TerminalPreferences::merged_saved(&app, pick);
        assert_eq!(
            saved,
            json!({ "shell": "zsh", "docker_shell_config": true })
        );
    }

    #[test]
    fn zsh_setup_follows_zshs_own_rule() {
        let home = tempfile::tempdir().unwrap();
        assert!(!has_zsh_setup(home.path(), None));
        assert!(has_zsh_setup(home.path(), Some("/x/zsh".as_ref())));
        std::fs::write(home.path().join(".zshenv"), "ZDOTDIR=~/.config/zsh\n").unwrap();
        assert!(has_zsh_setup(home.path(), None));
    }

    #[test]
    fn the_native_default_lives_outside_the_home_and_keeps_history_there() {
        let data = tempfile::tempdir().unwrap();
        let dir = native_default_zdotdir(data.path()).unwrap();
        assert!(dir.starts_with(data.path()));
        let rc = std::fs::read_to_string(dir.join(".zshrc")).unwrap();
        assert!(rc.contains("Using Handover's default zsh setup"));
        assert!(rc.contains("unset ZDOTDIR"));
        let setup = std::fs::read_to_string(dir.join("default.zsh")).unwrap();
        assert!(setup.contains(r#"HISTFILE="$HOME/.zsh_history""#));
        assert!(!setup.contains("atuin"), "atuin stays out of the defaults");
        // Writing again changes nothing.
        native_default_zdotdir(data.path()).unwrap();
    }

    #[test]
    fn the_default_is_the_login_shell_else_bash() {
        assert_eq!(default_shell(Some(Path::new("/bin/bash"))), Shell::Bash);
        assert_eq!(default_shell(Some(Path::new("/usr/bin/fish"))), Shell::Bash);
        assert_eq!(default_shell(None), Shell::Bash);
        if Shell::Zsh.find_on_host().is_some() {
            assert_eq!(default_shell(Some(Path::new("/usr/bin/zsh"))), Shell::Zsh);
        }
    }

    #[test]
    fn zsh_start_script_falls_back_on_an_old_image() {
        let script = Shell::Zsh.sandbox_start_script("/run/handover/env");
        assert!(script.starts_with(". /run/handover/env 2>/dev/null;"));
        assert!(script.contains("exec /bin/zsh -l"));
        assert!(script.ends_with("exec /bin/bash -l"));
    }
}
