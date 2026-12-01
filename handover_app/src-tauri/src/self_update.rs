//! Whether this copy of Handover can update itself (see the updater plugin
//! in `run()`). Only an AppImage can: deb and rpm installs belong to the
//! package manager, and a dev build to git. Installing renames the AppImage
//! in its folder, so that folder must be writable.

use std::ffi::CString;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

/// The AppImage this process runs from, if any (`$APPIMAGE`, set by its runtime).
fn appimage_path() -> Option<PathBuf> {
    std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

fn writable_dir(dir: &Path) -> bool {
    let Ok(c) = CString::new(dir.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: `c` is a valid NUL-terminated path.
    unsafe { libc::access(c.as_ptr(), libc::W_OK) == 0 }
}

/// True for an AppImage whose folder the user can write to.
#[tauri::command]
pub fn can_self_update() -> bool {
    appimage_path()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .is_some_and(|dir| writable_dir(&dir))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writable_dirs() {
        let dir = tempfile::tempdir().unwrap();
        assert!(writable_dir(dir.path()));
        assert!(!writable_dir(Path::new("/proc/1")));
    }
}
