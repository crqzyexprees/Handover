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
            Self::Bash => &[("~/.bash_it", ".bash_it"), ("~/.oh-my-bash", ".oh-my-bash")],
            Self::Zsh => &[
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
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct TerminalPreferences {
    pub shell: Shell,
    /// Copy the user's Shell Config into Docker Instances. Off by default:
    /// anything in those files (e.g. exported API keys) becomes readable
    /// inside the sandbox.
    #[serde(default)]
    pub docker_shell_config: bool,
}

/// Key under which the preferences live in the app's settings.
pub const PREFERENCES_KEY: &str = "terminal";

impl TerminalPreferences {
    /// The user's login shell when it is bash or zsh (so a bash user gets
    /// bash even with zsh installed), otherwise bash; own config off.
    pub fn defaults() -> Self {
        Self {
            shell: default_shell(login_shell().as_deref()),
            docker_shell_config: false,
        }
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
        assert!(prefs.docker_shell_config);

        let odd = json!({ "terminal": { "shell": "fish" } });
        let prefs = TerminalPreferences::from_app_config(&odd);
        assert_eq!(prefs.shell, TerminalPreferences::defaults().shell);
        assert!(
            !prefs.docker_shell_config,
            "own config is off unless turned on"
        );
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
