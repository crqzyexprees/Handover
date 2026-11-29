//! Desktop integration for the AppImage (Linux only).
//!
//! A taskbar shows a window's logo by matching its app id (`handover-desktop`,
//! the binary name, on both Wayland and X11) to an installed `.desktop` file
//! and that file's icon. A `.deb` or `.rpm` installs both; a bare AppImage
//! installs nothing, so on a fresh computer its window gets a generic icon.
//! When running from an AppImage we therefore add, in the user's own data
//! folder, `applications/handover-desktop.desktop` pointing at the AppImage
//! file and the app's icons, and keep them up to date if the AppImage moves.
//!
//! Only files named after the app are written. A `.desktop` file of that
//! name without our marker (the user's own) is left alone, and nothing is
//! added when another launcher entry (AppImageLauncher, Gear Lever, a
//! hand-made one) already starts this AppImage.

use std::path::{Path, PathBuf};

/// The window's app id and the icon's name; both are the binary's name.
pub const APP_ID: &str = "handover-desktop";
/// Marks a `.desktop` file as written (and so updatable) by this module.
const MARKER: &str = "X-Handover-AppImage=true";

/// Installs or refreshes the desktop entry and icons when running from an
/// AppImage. Never fails the app: problems are only logged.
pub fn integrate_appimage() {
    let (Some(appimage), Some(appdir)) = (std::env::var_os("APPIMAGE"), std::env::var_os("APPDIR"))
    else {
        return;
    };
    let Some(data_home) = data_home() else {
        return;
    };
    if let Err(e) = integrate(Path::new(&appimage), Path::new(&appdir), &data_home) {
        eprintln!("could not add Handover to the desktop's app list: {e}");
    }
}

/// `$XDG_DATA_HOME`, or `~/.local/share`.
fn data_home() -> Option<PathBuf> {
    std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
}

fn integrate(appimage: &Path, appdir: &Path, data_home: &Path) -> std::io::Result<()> {
    install_icons(appdir, data_home)?;

    let apps = data_home.join("applications");
    let ours = apps.join(format!("{APP_ID}.desktop"));
    let existing = std::fs::read_to_string(&ours).ok();
    if existing.as_deref().is_some_and(|c| !c.contains(MARKER)) {
        return Ok(()); // the user's own file
    }
    if existing.is_none() && another_entry_starts(&apps, &ours, appimage) {
        return Ok(());
    }
    let entry = desktop_entry(appimage);
    if existing.as_deref() != Some(entry.as_str()) {
        write_atomic(&ours, entry.as_bytes())?;
    }
    Ok(())
}

/// Copies `usr/share/icons/hicolor/<size>/apps/handover-desktop.png` from the
/// AppImage into the user's icon theme, rewriting only icons that changed.
fn install_icons(appdir: &Path, data_home: &Path) -> std::io::Result<()> {
    let icon = format!("{APP_ID}.png");
    let theme = appdir.join("usr/share/icons/hicolor");
    let Ok(sizes) = std::fs::read_dir(&theme) else {
        return Ok(());
    };
    for size in sizes.flatten() {
        let src = size.path().join("apps").join(&icon);
        let Ok(bytes) = std::fs::read(&src) else {
            continue;
        };
        let dest = data_home
            .join("icons/hicolor")
            .join(size.file_name())
            .join("apps")
            .join(&icon);
        if std::fs::read(&dest).ok().as_deref() != Some(bytes.as_slice()) {
            write_atomic(&dest, &bytes)?;
        }
    }
    Ok(())
}

/// Whether some other `.desktop` file in `apps` already launches `appimage`.
fn another_entry_starts(apps: &Path, ours: &Path, appimage: &Path) -> bool {
    let Some(target) = appimage.to_str() else {
        return false;
    };
    let Ok(entries) = std::fs::read_dir(apps) else {
        return false;
    };
    entries.flatten().any(|e| {
        let path = e.path();
        path != ours
            && path.extension().is_some_and(|x| x == "desktop")
            && std::fs::read_to_string(&path).is_ok_and(|c| {
                c.lines()
                    .any(|l| l.starts_with("Exec=") && exec_program(l) == Some(target))
            })
    })
}

/// The program an `Exec=` line runs, unquoted (enough to compare paths).
fn exec_program(line: &str) -> Option<&str> {
    let rest = line.strip_prefix("Exec=")?.trim_start();
    match rest.strip_prefix('"') {
        Some(quoted) => quoted.split('"').next(),
        None => rest.split_whitespace().next(),
    }
}

fn desktop_entry(appimage: &Path) -> String {
    let path = appimage.to_string_lossy();
    format!(
        "[Desktop Entry]\n\
         Type=Application\n\
         Name=Handover\n\
         Comment=Multi-terminal AI CLI orchestration\n\
         Exec={} %U\n\
         TryExec={}\n\
         Icon={APP_ID}\n\
         Terminal=false\n\
         Categories=Development;\n\
         StartupWMClass={APP_ID}\n\
         {MARKER}\n",
        exec_quote(&path),
        escape_value(&path),
    )
}

/// A path as one `Exec=` argument: quoted, with the characters the Desktop
/// Entry spec reserves inside quotes escaped, and `%` doubled.
fn exec_quote(path: &str) -> String {
    let mut out = String::from("\"");
    for c in path.chars() {
        match c {
            '"' | '`' | '$' | '\\' => {
                out.push('\\');
                out.push(c);
            }
            '%' => out.push_str("%%"),
            _ => out.push(c),
        }
    }
    out.push('"');
    escape_value(&out)
}

/// Escapes a string value for a `.desktop` file (backslash, newlines, tabs).
fn escape_value(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('\n', "\\n")
        .replace('\t', "\\t")
        .replace('\r', "\\r")
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("handover-tmp");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_appdir(root: &Path) -> PathBuf {
        let appdir = root.join("AppDir");
        for size in ["32x32", "128x128"] {
            let dir = appdir
                .join("usr/share/icons/hicolor")
                .join(size)
                .join("apps");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("handover-desktop.png"), size).unwrap();
        }
        appdir
    }

    #[test]
    fn installs_entry_and_icons_and_follows_a_moved_appimage() {
        let tmp = tempfile::tempdir().unwrap();
        let appdir = fake_appdir(tmp.path());
        let data = tmp.path().join("data");
        let entry = data.join("applications/handover-desktop.desktop");

        integrate(Path::new("/home/u/Apps/Handover.AppImage"), &appdir, &data).unwrap();
        let text = std::fs::read_to_string(&entry).unwrap();
        assert!(text.contains("Exec=\"/home/u/Apps/Handover.AppImage\" %U\n"));
        assert!(text.contains("StartupWMClass=handover-desktop\n"));
        assert!(text.contains("Icon=handover-desktop\n"));
        assert_eq!(
            std::fs::read_to_string(data.join("icons/hicolor/128x128/apps/handover-desktop.png"))
                .unwrap(),
            "128x128"
        );

        integrate(Path::new("/opt/Handover.AppImage"), &appdir, &data).unwrap();
        let text = std::fs::read_to_string(&entry).unwrap();
        assert!(
            text.contains("Exec=\"/opt/Handover.AppImage\" %U\n"),
            "{text}"
        );
    }

    #[test]
    fn leaves_the_users_own_file_and_other_launchers_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let appdir = fake_appdir(tmp.path());
        let data = tmp.path().join("data");
        let apps = data.join("applications");
        std::fs::create_dir_all(&apps).unwrap();

        // Another launcher already starts this AppImage: add nothing.
        std::fs::write(
            apps.join("appimagekit_x-Handover.desktop"),
            "[Desktop Entry]\nExec=/home/u/Handover.AppImage %U\n",
        )
        .unwrap();
        integrate(Path::new("/home/u/Handover.AppImage"), &appdir, &data).unwrap();
        assert!(!apps.join("handover-desktop.desktop").exists());

        // A same-named file without our marker is the user's: keep it.
        let own = apps.join("handover-desktop.desktop");
        std::fs::write(&own, "[Desktop Entry]\nName=Mine\n").unwrap();
        integrate(Path::new("/elsewhere/Handover.AppImage"), &appdir, &data).unwrap();
        assert_eq!(
            std::fs::read_to_string(&own).unwrap(),
            "[Desktop Entry]\nName=Mine\n"
        );
    }

    #[test]
    fn exec_paths_are_quoted_per_the_spec() {
        assert_eq!(exec_quote("/a b/H.AppImage"), "\"/a b/H.AppImage\"");
        // Per the spec, `"` is `\"` inside quotes and string escaping then
        // doubles its backslash; same for `$`.
        assert_eq!(exec_quote("/x/100%$\"q"), r#""/x/100%%\\$\\"q""#);
        assert_eq!(
            exec_program("Exec=\"/a b/H.AppImage\" %U"),
            Some("/a b/H.AppImage")
        );
        assert_eq!(exec_program("Exec=/a/H.AppImage %U"), Some("/a/H.AppImage"));
    }
}
