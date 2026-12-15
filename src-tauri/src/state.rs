//! Shared application state.

use crate::search::SearchIndexHandle;
use crate::watcher::WatcherHandle;
use parking_lot::Mutex;
use std::collections::HashSet;
use std::path::PathBuf;

pub struct AppState {
    /// Lazily started on the first `watch_dir`; None until then.
    pub watcher: Mutex<Option<WatcherHandle>>,
    /// Directories currently under watch (one per expanded tree node).
    pub watched: Mutex<HashSet<PathBuf>>,
    /// Search index handle; None until the background init thread stores it.
    pub search: Mutex<Option<SearchIndexHandle>>,
    /// Join handle for the background search-init thread (index
    /// open/create/repair + indexer-thread spawn). Present from
    /// `search::init_search_background` until the exit handler joins it; a
    /// completed handle joins instantly, so no cleanup on completion needed.
    pub search_init: Mutex<Option<std::thread::JoinHandle<()>>>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            watcher: Mutex::new(None),
            watched: Mutex::new(HashSet::new()),
            search: Mutex::new(None),
            search_init: Mutex::new(None),
        }
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}
