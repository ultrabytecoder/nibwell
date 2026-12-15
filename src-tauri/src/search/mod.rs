//! Global search: a tantivy index over all `.md`/`.txt` files on disk.
//!
//! - `schema` — tantivy schema, tokenizers, field handles.
//! - `walker` — whole-disk walk, exclude lists, file eligibility.
//! - `indexer` — scan execution, incremental diff, indexer thread.
//! - `query` (P10.4) — query construction, snippets, search execution.

pub mod indexer;
pub mod query;
pub mod schema;
pub mod walker;

pub use query::execute_search;

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use tantivy::IndexReader;
use tantivy::indexer::IndexWriter;
use tantivy::schema::Schema;
use tauri::Manager;

use crate::config;
use crate::errors::{AppError, AppResult};
use crate::search::indexer::INDEXER_MEMORY_BUDGET_BYTES;
use crate::search::schema::{SearchAnalyzers, SearchFields};
use crate::state::AppState;

/// Event name emitted to the frontend on scan progress updates.
pub const SEARCH_PROGRESS_EVENT: &str = "search://progress";
/// Upper bound for joining the indexer thread on app exit (seconds).
pub const SHUTDOWN_JOIN_TIMEOUT_SECS: u64 = 5;

/// Current phase of the search indexer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SearchIndexPhase {
    /// Index is open and ready; no scan in progress.
    Idle,
    /// A scan is in progress (walking directories and indexing files).
    Scanning,
    /// The IndexWriter is committing pending documents.
    Committing,
    /// The last scan completed successfully.
    Ready,
    /// The last scan/commit failed; see `error_message`.
    Error,
}

/// Progress/status of the search index. Sent over `search://progress` and
/// returned by the `search_status` command.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchIndexProgress {
    /// Current phase of the indexer.
    pub phase: SearchIndexPhase,
    /// Target (.md/.txt) files examined in the current scan.
    pub scanned: u64,
    /// New files added to the index in the current scan.
    pub added: u64,
    /// Existing files re-indexed (content changed) in the current scan.
    pub updated: u64,
    /// Files removed from the index (deleted, or became ineligible).
    pub removed: u64,
    /// Files skipped because they exceeded the size cap.
    pub skipped_size: u64,
    /// Files skipped because they were not valid UTF-8.
    pub skipped_non_utf8: u64,
    /// Files skipped because they contained binary data (NUL bytes).
    pub skipped_binary: u64,
    /// Directories/files that caused I/O errors (EACCES, etc.).
    pub errors: u64,
    /// Elapsed milliseconds since the current scan started.
    pub elapsed_ms: u64,
    /// The root currently being walked.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_dir: Option<PathBuf>,
    /// Total documents currently in the index.
    pub total_indexed: u64,
    /// ISO 8601 timestamp of the last completed scan (null if never).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_scan_completed: Option<String>,
    /// Error message when `phase == Error` (e.g. disk full on commit).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
}

/// Commands sent to the indexer thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IndexerCommand {
    /// Trigger an incremental scan (detect new/modified/deleted files).
    StartScan,
    /// Clear the index and do a full rebuild.
    Reindex,
    /// Stop the indexer thread (shutdown).
    Stop,
}

/// Handle to the running search index: shared read-side state, the command
/// channel to the indexer thread, and the thread's join handle.
///
/// The `IndexWriter` lives exclusively on the indexer thread (it is `Send`
/// but not `Sync`); everything here is safe to share.
pub struct SearchIndexHandle {
    /// Thread-safe reader for search queries. Clone is O(1) (Arc bump).
    pub reader: IndexReader,
    /// Schema (Clone, Arc-based).
    pub schema: Schema,
    /// Field handles (Copy).
    pub fields: SearchFields,
    /// Tokenizer analyzers for query-time tokenization (Clone).
    pub analyzers: SearchAnalyzers,
    /// Sender to the indexer thread.
    pub cmd_tx: std::sync::mpsc::Sender<IndexerCommand>,
    /// Current status; updated by the indexer thread, read by commands.
    pub status: Arc<RwLock<SearchIndexProgress>>,
    /// Join handle for clean shutdown.
    pub thread: parking_lot::Mutex<Option<std::thread::JoinHandle<()>>>,
}

fn path_err(e: tauri::Error) -> AppError {
    AppError::Search(format!("path resolver error: {e}"))
}

/// Open (or create/repair) the search index, spawn the indexer thread, and
/// store the handle in AppState.
///
/// When `search_enabled` is false the index is still opened (an existing one
/// stays usable) but no scan is started.
fn init_search(app: &tauri::AppHandle) -> AppResult<()> {
    let config_dir = app.path().app_config_dir().map_err(path_err)?;
    let index_dir = app
        .path()
        .app_local_data_dir()
        .map_err(path_err)?
        .join("search-index");
    std::fs::create_dir_all(&index_dir)?;

    let settings = config::load(&config_dir);
    let schema = schema::build_schema();
    let index = indexer::open_or_create_index(&index_dir, &schema)?;
    schema::register_tokenizers(&index);
    let fields = schema::extract_fields(&index.schema())?;
    let reader = index
        .reader()
        .map_err(|e| AppError::Search(e.to_string()))?;
    let writer: IndexWriter = index
        .writer(INDEXER_MEMORY_BUDGET_BYTES)
        .map_err(|e| AppError::Search(e.to_string()))?;

    let status = Arc::new(RwLock::new(SearchIndexProgress {
        phase: SearchIndexPhase::Idle,
        scanned: 0,
        added: 0,
        updated: 0,
        removed: 0,
        skipped_size: 0,
        skipped_non_utf8: 0,
        skipped_binary: 0,
        errors: 0,
        elapsed_ms: 0,
        current_dir: None,
        total_indexed: reader.searcher().num_docs(),
        last_scan_completed: None,
        error_message: None,
    }));

    let (cmd_tx, cmd_rx) = std::sync::mpsc::channel();
    let stop_flag = Arc::new(AtomicBool::new(false));
    let loop_reader = reader.clone();
    let thread = {
        let app = app.clone();
        let status = status.clone();
        std::thread::Builder::new()
            .name("nibwell-search-indexer".into())
            .spawn(move || {
                let ctx = indexer::IndexerContext {
                    writer,
                    reader: loop_reader,
                    fields,
                    app,
                    status,
                    stop_flag,
                    index_dir,
                    config_dir,
                };
                indexer::indexer_loop(cmd_rx, ctx)
            })
            .map_err(|e| AppError::Search(e.to_string()))?
    };

    let handle = SearchIndexHandle {
        reader,
        schema,
        fields,
        analyzers: SearchAnalyzers {
            simple_lower: schema::simple_lower_analyzer(),
            edge_ngram_lower: schema::edge_ngram_lower_analyzer(),
        },
        cmd_tx: cmd_tx.clone(),
        status,
        thread: parking_lot::Mutex::new(Some(thread)),
    };
    {
        let state = app.state::<AppState>();
        *state.search.lock() = Some(handle);
    }

    if settings.search_enabled {
        let _ = cmd_tx.send(IndexerCommand::StartScan);
    }
    Ok(())
}

/// Initialize the search index on a background thread so that index
/// open/create/repair never blocks app startup (the window shows
/// immediately). The heavy initial scan already runs on the indexer thread,
/// which this init spawns.
///
/// A failure is logged, not propagated: the app must start regardless, and
/// search commands report "not initialized" until init succeeds (the
/// frontend retries the status load briefly while init is in flight).
pub fn init_search_background(app: &tauri::AppHandle) {
    let app = app.clone();
    let thread = match std::thread::Builder::new()
        .name("nibwell-search-init".into())
        .spawn({
            let app = app.clone();
            move || {
                if let Err(e) = init_search(&app) {
                    log::error!("failed to initialize search index: {e}");
                }
            }
        }) {
        Ok(t) => t,
        Err(e) => {
            log::error!("failed to spawn search-init thread: {e}");
            return;
        }
    };
    let state = app.state::<AppState>();
    *state.search_init.lock() = Some(thread);
}

/// Stop the search indexer (commit + join with a timeout). Called from the
/// `RunEvent::Exit` handler.
///
/// A still-running init thread is joined first: exiting while the index is
/// mid-rebuild would leave a partial index and force a full rescan on next
/// start (an interrupted commit is crash-safe, but a deleted-and-recreated
/// dir is not recoverable). If the init join times out (stuck I/O), the
/// handle may be stored after we move on — the process is exiting anyway,
/// and the indexer it spawns is reaped with it.
pub fn shutdown_search(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        if let Some(init_thread) = state.search_init.lock().take() {
            indexer::join_with_timeout(
                init_thread,
                Duration::from_secs(SHUTDOWN_JOIN_TIMEOUT_SECS),
            );
        }
        let handle = {
            let guard = state.search.lock();
            guard
                .as_ref()
                .map(|h| (h.cmd_tx.clone(), h.thread.lock().take()))
        };
        if let Some((cmd_tx, thread)) = handle {
            let _ = cmd_tx.send(IndexerCommand::Stop);
            if let Some(thread) = thread {
                indexer::join_with_timeout(thread, Duration::from_secs(SHUTDOWN_JOIN_TIMEOUT_SECS));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_serializes_camel_case() {
        let p = SearchIndexProgress {
            phase: SearchIndexPhase::Scanning,
            scanned: 1,
            added: 2,
            updated: 3,
            removed: 4,
            skipped_size: 5,
            skipped_non_utf8: 6,
            skipped_binary: 7,
            errors: 8,
            elapsed_ms: 9,
            current_dir: Some(PathBuf::from("/")),
            total_indexed: 10,
            last_scan_completed: None,
            error_message: None,
        };
        let json = serde_json::to_string(&p).unwrap();
        assert!(json.contains("\"phase\":\"scanning\""));
        assert!(json.contains("\"skippedNonUtf8\":6"));
        assert!(json.contains("\"totalIndexed\":10"));
        // Some fields are present, others (None) are omitted entirely.
        assert!(json.contains("\"currentDir\""));
        assert!(!json.contains("lastScanCompleted"));
        assert!(!json.contains("errorMessage"));
    }
}
