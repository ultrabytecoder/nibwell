//! Filesystem commands for the file-tree panel.
//!
//! There is no "workspace" concept: the tree is a full filesystem browser.
//! Only directories currently expanded in the tree are watched.

use crate::errors::{AppError, AppResult};
use crate::state::AppState;
use crate::tree::{enumerate_dir, fs_roots as roots};
use crate::watcher::{self, WatcherHandle};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State};

/// Enumerate a single directory level (folders first, then files).
/// `show_hidden` includes dotfiles when true.
#[tauri::command]
pub fn list_dir(path: String, show_hidden: Option<bool>) -> AppResult<Vec<crate::types::TreeNode>> {
    enumerate_dir(&PathBuf::from(path), show_hidden.unwrap_or(false))
}

/// Top-level roots for the tree panel.
#[tauri::command]
pub fn fs_roots() -> Vec<PathBuf> {
    roots()
}

/// The current user's home directory (for the default tree expansion).
/// `None` when the platform cannot determine it.
#[tauri::command]
pub fn home_dir() -> Option<PathBuf> {
    std::env::home_dir()
}

#[tauri::command]
pub fn file_exists(path: String) -> bool {
    PathBuf::from(path).exists()
}

/// Atomic write: write to a temp file next to the target, then rename into place.
/// Returns the new file metadata.
#[tauri::command]
pub fn write_file(path: String, content: String) -> AppResult<crate::types::FileMeta> {
    let p = PathBuf::from(path);
    if !p.parent().map(|d| d.exists()).unwrap_or(false) {
        return Err(AppError::NotFound(p.display().to_string()));
    }
    // Atomic save: scratch file renamed into place. The name is shared with
    // the watcher (which uses it to recognize our own saves as modifications
    // rather than external renames). See `crate::atomic`.
    let tmp = crate::atomic::tmp_path_for(&p);
    std::fs::write(&tmp, content.as_bytes())?;
    // A tmp+rename write creates the file with umask permissions, which would
    // drop the existing file's mode bits (e.g. the executable bit of a .sh
    // script: 0755 -> 0644). Copy the target's permissions onto the temp
    // file before renaming. Ownership is intentionally not preserved
    // (rename re-parents the file to the current user); on Windows this
    // only carries the read-only attribute, so it is a no-op in practice.
    if let Ok(existing) = std::fs::metadata(&p) {
        std::fs::set_permissions(&tmp, existing.permissions())?;
    }
    std::fs::rename(&tmp, &p)?;
    meta_of(&p)
}

/// Create an empty file. Fails if it already exists.
#[tauri::command]
pub fn create_file(path: String) -> AppResult<()> {
    let p = PathBuf::from(path);
    if p.exists() {
        return Err(AppError::Io(format!("already exists: {}", p.display())));
    }
    std::fs::write(&p, "")?;
    Ok(())
}

#[tauri::command]
pub fn create_dir(path: String) -> AppResult<()> {
    std::fs::create_dir_all(PathBuf::from(path))?;
    Ok(())
}

#[tauri::command]
pub fn rename_node(old_path: String, new_path: String) -> AppResult<()> {
    std::fs::rename(PathBuf::from(old_path), PathBuf::from(new_path))?;
    Ok(())
}

#[tauri::command]
pub fn delete_node(path: String) -> AppResult<()> {
    let p = PathBuf::from(path);
    if p.is_dir() {
        std::fs::remove_dir_all(&p)?;
    } else {
        std::fs::remove_file(&p)?;
    }
    Ok(())
}

/// xxhash64 of the file content (lowercase hex, 16 chars).
#[tauri::command]
pub fn get_file_hash(path: String) -> AppResult<String> {
    let bytes = std::fs::read(PathBuf::from(path))?;
    Ok(format!("{:016x}", xxhash_rust::xxh64::xxh64(&bytes, 0)))
}

fn meta_of(p: &std::path::Path) -> AppResult<crate::types::FileMeta> {
    let meta = p.metadata()?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| {
            let ms = t
                .duration_since(std::time::UNIX_EPOCH)
                .ok()
                .and_then(|d| i64::try_from(d.as_millis()).ok())?;
            chrono::DateTime::from_timestamp_millis(ms).map(|dt| dt.to_rfc3339())
        })
        .unwrap_or_default();
    Ok(crate::types::FileMeta {
        size: meta.len(),
        modified,
    })
}

/// Start watching a directory (called when a folder is expanded).
/// If the running watcher was built with different polling settings, it is
/// rebuilt (re-adding all currently watched directories) so the new mode
/// applies without a restart.
#[tauri::command]
pub fn watch_dir(path: String, app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    let dir = PathBuf::from(path);
    let watched_now: Vec<PathBuf> = state.watched.lock().iter().cloned().collect();
    if watched_now.contains(&dir) {
        return Ok(());
    }
    let (poll, interval) = app
        .path()
        .app_config_dir()
        .map(|d| crate::config::poll_config(&d))
        .unwrap_or((false, 2000));
    let mut guard = state.watcher.lock();
    // If the running watcher was built with different polling settings,
    // rebuild it (preserving all watched directories); no-op when none yet.
    crate::watcher::rebuild_if_changed(&mut guard, &watched_now, app.clone(), poll, interval)
        .map_err(|e| AppError::Watch(e.to_string()))?;
    let handle: &mut WatcherHandle = match guard.as_mut() {
        Some(h) => h,
        None => {
            let h = watcher::start_watcher(app, poll, interval)
                .map_err(|e| AppError::Watch(e.to_string()))?;
            guard.insert(h)
        }
    };
    handle
        .add_dir(&dir)
        .map_err(|e| AppError::Watch(e.to_string()))?;
    state.watched.lock().insert(dir);
    Ok(())
}

/// Stop watching a directory (called when a folder is collapsed).
#[tauri::command]
pub fn unwatch_dir(path: String, state: State<'_, AppState>) -> AppResult<()> {
    let dir = PathBuf::from(path);
    if !state.watched.lock().remove(&dir) {
        return Ok(());
    }
    if let Some(h) = state.watcher.lock().as_mut() {
        let _ = h
            .remove_dir(&dir)
            .map_err(|e| AppError::Watch(e.to_string()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn write_and_read_back() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.md");
        write_file(p.display().to_string(), "hello".into()).unwrap();
        assert_eq!(fs::read_to_string(&p).unwrap(), "hello");
        // No leftover tmp file.
        assert_eq!(dir.path().read_dir().unwrap().count(), 1);
    }

    #[test]
    fn write_overwrites_existing() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.md");
        write_file(p.display().to_string(), "v1".into()).unwrap();
        write_file(p.display().to_string(), "v2".into()).unwrap();
        assert_eq!(fs::read_to_string(&p).unwrap(), "v2");
    }

    #[test]
    fn write_to_missing_parent_fails() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("nope/a.md");
        assert!(matches!(
            write_file(p.display().to_string(), "x".into()),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn write_new_file() {
        // New file: nothing to preserve, the write still succeeds.
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("new.txt");
        write_file(p.display().to_string(), "hello".into()).unwrap();
        assert_eq!(fs::read_to_string(&p).unwrap(), "hello");
    }

    #[cfg(unix)]
    #[test]
    fn write_preserves_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("script.sh");
        fs::write(&p, "#!/bin/sh\n").unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        write_file(p.display().to_string(), "#!/bin/sh\necho hi\n".into()).unwrap();
        let mode = fs::metadata(&p).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o755, "executable bit must be preserved");
    }

    #[test]
    fn file_lifecycle() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("f.md");
        let d = dir.path().join("sub");

        create_file(f.display().to_string()).unwrap();
        assert!(f.exists());
        assert!(create_file(f.display().to_string()).is_err());

        create_dir(d.display().to_string()).unwrap();
        assert!(d.is_dir());

        let moved = dir.path().join("moved.md");
        rename_node(f.display().to_string(), moved.display().to_string()).unwrap();
        assert!(moved.exists());
        assert!(!f.exists());

        delete_node(moved.display().to_string()).unwrap();
        assert!(!moved.exists());

        delete_node(d.display().to_string()).unwrap();
        assert!(!d.exists());
    }

    #[test]
    fn hash_is_deterministic() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("h.md");
        fs::write(&p, "abc").unwrap();
        let h1 = get_file_hash(p.display().to_string()).unwrap();
        let h2 = get_file_hash(p.display().to_string()).unwrap();
        assert_eq!(h1, h2);
        assert_eq!(h1.len(), 16);
        fs::write(&p, "abcd").unwrap();
        let h3 = get_file_hash(p.display().to_string()).unwrap();
        assert_ne!(h1, h3);
    }

    #[test]
    fn write_returns_meta() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("m.md");
        let meta = write_file(p.display().to_string(), "12345".into()).unwrap();
        assert_eq!(meta.size, 5);
        assert!(!meta.modified.is_empty());
    }
}
