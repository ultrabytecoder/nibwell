//! Filesystem watcher with debounced event emission.
//!
//! Only directories currently expanded in the tree are watched
//! (non-recursively); the set is managed via `add_dir` / `remove_dir`.

use crate::atomic::{is_own_atomic_save, is_tmp_file};
use crate::types::{FsEvent, FsEventKind};
use notify::event::ModifyKind;
use notify::{Config, EventKind, PollWatcher, RecommendedWatcher, RecursiveMode, Watcher};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;

/// Debounce window for coalescing watcher events.
const DEBOUNCE: Duration = Duration::from_millis(500);
/// Event name emitted to the frontend.
pub const FS_EVENT: &str = "fs://changed";

/// Which backend reports FS changes: the OS-native event API, or a
/// filesystem poller (for network drives that do not emit native events).
enum Backend {
    Native(RecommendedWatcher),
    Poll(PollWatcher),
}

impl Backend {
    fn add_dir(&mut self, dir: &Path) -> notify::Result<()> {
        match self {
            Backend::Native(w) => w.watch(dir, RecursiveMode::NonRecursive),
            Backend::Poll(w) => w.watch(dir, RecursiveMode::NonRecursive),
        }
    }

    fn remove_dir(&mut self, dir: &Path) -> notify::Result<()> {
        match self {
            Backend::Native(w) => w.unwatch(dir),
            Backend::Poll(w) => w.unwatch(dir),
        }
    }
}

pub struct WatcherHandle {
    stop_tx: mpsc::Sender<()>,
    task: tauri::async_runtime::JoinHandle<()>,
    backend: Backend,
    /// The `(poll, poll_interval_ms)` this backend was built with.
    pub poll: (bool, u64),
}

impl WatcherHandle {
    /// Start watching a single directory (non-recursive).
    pub fn add_dir(&mut self, dir: &Path) -> notify::Result<()> {
        self.backend.add_dir(dir)
    }

    /// Stop watching a directory.
    pub fn remove_dir(&mut self, dir: &Path) -> notify::Result<()> {
        self.backend.remove_dir(dir)
    }
}

impl Drop for WatcherHandle {
    fn drop(&mut self) {
        let _ = self.stop_tx.blocking_send(());
        self.task.abort();
    }
}

/// Map a notify event kind to our IPC kind. For renames the source path
/// (first in `paths`) becomes `old_path`.
fn map_kind(kind: &EventKind, paths: &[PathBuf]) -> Option<(FsEventKind, Option<PathBuf>)> {
    use EventKind::*;
    match kind {
        Create(_) => Some((FsEventKind::Created, None)),
        Modify(ModifyKind::Name(_)) => {
            let old_path = paths.first().cloned();
            Some((FsEventKind::Renamed, old_path))
        }
        Modify(_) => Some((FsEventKind::Modified, None)),
        Remove(_) => Some((FsEventKind::Removed, None)),
        _ => None,
    }
}

/// Reclassify events produced by the app's own atomic save (tmp + rename)
/// so they do not reach the frontend as external renames. Returns `None`
/// when the event should be dropped entirely.
///
/// - Events about the scratch file itself (`.​{name}.nibwell-tmp`) are
///   dropped: the frontend never needs to see it.
/// - A rename whose source is our scratch file for the target — or the
///   backend's rename-half artifact where source == target — is reported as a
///   plain modification instead of a rename. Without this, every save
///   (manual or autosave) would mark the open tab as
///   "renamed or moved externally".
fn normalize_own_save(
    kind: FsEventKind,
    path: &Path,
    old_path: &Option<PathBuf>,
) -> Option<(FsEventKind, Option<PathBuf>)> {
    if is_tmp_file(path) {
        return None;
    }
    if kind == FsEventKind::Renamed
        && let Some(old) = old_path
        && (is_own_atomic_save(old, path) || old == path)
    {
        return Some((FsEventKind::Modified, None));
    }
    Some((kind, old_path.clone()))
}

/// Coalesce events that share the same path, keeping the last one.
fn coalesce(mut events: Vec<FsEvent>) -> Vec<FsEvent> {
    let mut out: Vec<FsEvent> = Vec::with_capacity(events.len());
    for ev in events.drain(..) {
        match out.iter_mut().find(|e| e.path == ev.path) {
            Some(slot) => *slot = ev,
            None => out.push(ev),
        }
    }
    out
}

/// Create a (not yet watching anything) watcher and spawn its event loop,
/// which emits coalesced `FsEvent`s on `FS_EVENT` to all windows.
/// When `poll` is true a filesystem poller is used (for network drives);
/// `poll_interval_ms` controls its frequency.
pub fn start_watcher(
    app: AppHandle,
    poll: bool,
    poll_interval_ms: u64,
) -> notify::Result<WatcherHandle> {
    let (tx, mut rx) = mpsc::unbounded_channel::<FsEvent>();
    let (stop_tx, mut stop_rx) = mpsc::channel::<()>(1);

    let on_event = move |res: notify::Result<notify::Event>| {
        if let Ok(ev) = res {
            let paths = ev.paths;
            let Some((kind, old_path)) = map_kind(&ev.kind, &paths) else {
                return;
            };
            // For renames the target (new) path is last.
            let Some(path) = paths.last().cloned() else {
                return;
            };
            let Some((kind, old_path)) = normalize_own_save(kind, &path, &old_path) else {
                return;
            };
            let _ = tx.send(FsEvent {
                path,
                kind,
                old_path,
            });
        }
    };

    let backend = if poll {
        let cfg =
            Config::default().with_poll_interval(Duration::from_millis(poll_interval_ms.max(200)));
        Backend::Poll(PollWatcher::new(on_event, cfg)?)
    } else {
        Backend::Native(RecommendedWatcher::new(on_event, Config::default())?)
    };

    // NOTE: `tauri::async_runtime::spawn`, NOT `tokio::spawn`. This function
    // is reached from sync commands (which run on the main thread, outside
    // any Tokio runtime), so a bare `tokio::spawn` panics with "there is no
    // reactor running". Tauri's managed runtime is always alive while the
    // app runs, so spawning onto it works from any context.
    let task = tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(DEBOUNCE);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut pending: Vec<FsEvent> = Vec::new();

        loop {
            tokio::select! {
                _ = interval.tick() => {
                    if !pending.is_empty() {
                        let events = coalesce(std::mem::take(&mut pending));
                        let _ = app.emit(FS_EVENT, &events);
                    }
                }
                maybe = rx.recv() => {
                    match maybe {
                        Some(ev) => pending.push(ev),
                        None => break,
                    }
                }
                _ = stop_rx.recv() => break,
            }
        }
    });

    Ok(WatcherHandle {
        stop_tx,
        task,
        backend,
        poll: (poll, poll_interval_ms),
    })
}

/// Rebuild the running watcher if it was built with different polling
/// settings than `(poll, poll_interval_ms)`. Preserves all currently
/// watched directories. A no-op when no watcher is running yet.
pub fn rebuild_if_changed(
    handle: &mut Option<WatcherHandle>,
    watched: &[PathBuf],
    app: AppHandle,
    poll: bool,
    poll_interval_ms: u64,
) -> notify::Result<()> {
    let needs_rebuild = matches!(
        handle.as_ref().map(|h| h.poll),
        Some(cur) if cur != (poll, poll_interval_ms)
    );
    if !needs_rebuild {
        return Ok(());
    }
    let fresh = start_watcher(app.clone(), poll, poll_interval_ms)?;
    let mut fresh = Some(fresh);
    for dir in watched {
        fresh.as_mut().unwrap().add_dir(dir)?;
    }
    *handle = fresh;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn ev(path: &str, kind: FsEventKind) -> FsEvent {
        FsEvent {
            path: PathBuf::from(path),
            kind,
            old_path: None,
        }
    }

    #[test]
    fn coalesce_keeps_last_per_path() {
        let events = vec![
            ev("/a/b.md", FsEventKind::Created),
            ev("/a/c.md", FsEventKind::Removed),
            ev("/a/b.md", FsEventKind::Modified),
        ];
        let out = coalesce(events);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].path, PathBuf::from("/a/b.md"));
        assert_eq!(out[0].kind, FsEventKind::Modified);
        assert_eq!(out[1].path, PathBuf::from("/a/c.md"));
        assert_eq!(out[1].kind, FsEventKind::Removed);
    }

    #[test]
    fn coalesce_empty() {
        assert!(coalesce(Vec::new()).is_empty());
    }

    // --- own-atomic-save normalization -----------------------------------

    #[test]
    fn own_atomic_save_becomes_modified() {
        let target = PathBuf::from("/docs/notes.md");
        let tmp = PathBuf::from("/docs/.notes.md.nibwell-tmp");
        let (kind, old) = normalize_own_save(FsEventKind::Renamed, &target, &Some(tmp)).unwrap();
        assert_eq!(kind, FsEventKind::Modified);
        assert_eq!(old, None);
    }

    #[test]
    fn rename_half_artifact_becomes_modified() {
        // Backends emit a rename-half where source == target (e.g. the
        // `Name(To)` of an inotify rename); it is not a real rename.
        let target = PathBuf::from("/docs/notes.md");
        let (kind, old) =
            normalize_own_save(FsEventKind::Renamed, &target, &Some(target.clone())).unwrap();
        assert_eq!(kind, FsEventKind::Modified);
        assert_eq!(old, None);
    }

    #[test]
    fn scratch_file_events_are_dropped() {
        let tmp = PathBuf::from("/docs/.notes.md.nibwell-tmp");
        assert!(normalize_own_save(FsEventKind::Created, &tmp, &None).is_none());
        assert!(normalize_own_save(FsEventKind::Renamed, &tmp, &Some(tmp.clone())).is_none());
        assert!(normalize_own_save(FsEventKind::Removed, &tmp, &None).is_none());
    }

    #[test]
    fn real_external_rename_is_kept() {
        let target = PathBuf::from("/docs/notes.md");
        let other = PathBuf::from("/docs/other.md");
        let (kind, old) =
            normalize_own_save(FsEventKind::Renamed, &target, &Some(other.clone())).unwrap();
        assert_eq!(kind, FsEventKind::Renamed);
        assert_eq!(old, Some(other));
    }

    #[test]
    fn plain_modified_passes_through() {
        let target = PathBuf::from("/docs/notes.md");
        let (kind, old) = normalize_own_save(FsEventKind::Modified, &target, &None).unwrap();
        assert_eq!(kind, FsEventKind::Modified);
        assert_eq!(old, None);
    }

    /// End-to-end regression: a real atomic save (tmp write + rename over an
    /// existing file) in a watched directory must NOT surface as a `Renamed`
    /// event for the target path — that is what used to make the editor show
    /// "File was renamed or moved externally" on every autosave. It must be
    /// reported (if at all) as a modification, and the scratch file must not
    /// leak through.
    #[test]
    #[cfg(unix)]
    fn atomic_save_is_not_reported_as_rename() {
        use notify::RecursiveMode;
        use notify::Watcher as _;
        use std::thread;
        use std::time::Duration;

        let dir = tempfile::tempdir().unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel::<FsEvent>();

        let handler = {
            let tx = tx.clone();
            move |res: notify::Result<notify::Event>| {
                if let Ok(ev) = res
                    && let paths = ev.paths
                    && let Some((kind, old_path)) = map_kind(&ev.kind, &paths)
                    && let Some(path) = paths.last().cloned()
                    && let Some((kind, old_path)) = normalize_own_save(kind, &path, &old_path)
                {
                    let _ = tx.send(FsEvent {
                        path,
                        kind,
                        old_path,
                    });
                }
            }
        };

        let mut w = notify::RecommendedWatcher::new(handler, notify::Config::default()).unwrap();
        w.watch(dir.path(), RecursiveMode::NonRecursive).unwrap();
        thread::sleep(Duration::from_millis(200));

        // Perform the app's atomic save sequence on an existing file.
        let target = dir.path().join("notes.md");
        std::fs::write(&target, "v1").unwrap();
        thread::sleep(Duration::from_millis(200));
        let tmp = crate::atomic::tmp_path_for(&target);
        std::fs::write(&tmp, "v2").unwrap();
        std::fs::rename(&tmp, &target).unwrap();
        thread::sleep(Duration::from_millis(500));

        // Drain everything the watcher emitted.
        let mut emitted: Vec<FsEvent> = Vec::new();
        while let Ok(ev) = rx.try_recv() {
            emitted.push(ev);
        }
        let coalesced = coalesce(emitted);

        // The scratch file must never be reported.
        assert!(
            !coalesced.iter().any(|e| is_tmp_file(&e.path)),
            "scratch file leaked to the frontend: {coalesced:?}"
        );
        // The target path must not be reported as a rename.
        assert!(
            !coalesced
                .iter()
                .any(|e| e.path == target && e.kind == FsEventKind::Renamed),
            "atomic save was reported as a rename of the target: {coalesced:?}"
        );
    }
}
