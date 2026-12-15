//! Scan execution, incremental diff, and the indexer thread.
//!
//! The indexer runs on a dedicated OS thread (blocking file I/O must not run
//! on the tokio pool) and owns the `IndexWriter`. Searches use a cloned
//! `IndexReader` and only ever see committed state, so search-during-indexing
//! is safe by tantivy's reader/writer semantics.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use parking_lot::RwLock;
use tantivy::directory::MmapDirectory;
use tantivy::indexer::IndexWriter;
use tantivy::schema::{Schema, TantivyDocument, Value};
use tantivy::{Index, IndexReader, Term, doc};
use tauri::{AppHandle, Emitter};
use walkdir::WalkDir;

use crate::config::{self, Settings};
use crate::errors::{AppError, AppResult};
use crate::search::schema::SearchFields;
use crate::search::walker::{self, ReadOutcome, ScanConfig, SkipReason};
use crate::search::{IndexerCommand, SearchIndexPhase, SearchIndexProgress};
use crate::tree;

/// Tantivy writer memory budget: 50 MB. Balances commit frequency against
/// memory use for a desktop app.
pub const INDEXER_MEMORY_BUDGET_BYTES: usize = 50_000_000;
/// Emit a progress event every N target files examined.
const PROGRESS_EVERY: u64 = 100;
/// Doc-store reader cache size for the one-shot index-state load.
const DOCSTORE_CACHE_BLOCKS: usize = 100;

/// Open (or create/repair) the search index on disk.
///
/// Missing index → created. Corrupt index or schema mismatch → deleted and
/// rebuilt. The index is regenerable, so repair is silent (progress events
/// tell the UI what is happening).
pub fn open_or_create_index(index_dir: &Path, schema: &Schema) -> AppResult<Index> {
    let dir = MmapDirectory::open(index_dir)
        .map_err(|e| AppError::Search(format!("open index dir: {e}")))?;
    match Index::open_or_create(dir, schema.clone()) {
        Ok(index) if index.schema() == *schema => Ok(index),
        Ok(_) => {
            log::warn!(
                "search index schema mismatch at {}; rebuilding",
                index_dir.display()
            );
            rebuild_index(index_dir, schema)
        }
        Err(e) => {
            log::warn!(
                "search index at {} is unusable ({}); rebuilding",
                index_dir.display(),
                e
            );
            rebuild_index(index_dir, schema)
        }
    }
}

fn rebuild_index(index_dir: &Path, schema: &Schema) -> AppResult<Index> {
    let _ = std::fs::remove_dir_all(index_dir);
    std::fs::create_dir_all(index_dir)?;
    Index::create_in_dir(index_dir, schema.clone()).map_err(|e| AppError::Search(e.to_string()))
}

/// Load the existing (path → (mtime, size)) map from the last committed
/// index state. Deleted docs are skipped (their doc-store reads fail).
fn load_existing_index(reader: &IndexReader, fields: SearchFields) -> HashMap<PathBuf, (i64, u64)> {
    let searcher = reader.searcher();
    let mut map = HashMap::new();
    for segment_reader in searcher.segment_readers() {
        let store_reader = match segment_reader.get_store_reader(DOCSTORE_CACHE_BLOCKS) {
            Ok(sr) => sr,
            Err(e) => {
                log::warn!("search index: store reader failed: {e}");
                continue;
            }
        };
        for doc_id in 0..segment_reader.max_doc() {
            let doc = match store_reader.get::<TantivyDocument>(doc_id) {
                Ok(d) => d,
                Err(_) => continue, // deleted doc
            };
            let path_str = match doc.get_first(fields.path).and_then(|v| v.as_str()) {
                Some(p) => p,
                None => continue,
            };
            let mtime = doc
                .get_first(fields.mtime)
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let size = doc
                .get_first(fields.size)
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            map.insert(PathBuf::from(path_str), (mtime, size));
        }
    }
    map
}

/// Index one document (delete-then-add is handled by the caller for updates).
fn add_document(
    writer: &IndexWriter,
    fields: SearchFields,
    path: &Path,
    content: &str,
    size: u64,
    mtime: i64,
) -> AppResult<()> {
    let path_str = path.to_string_lossy().into_owned();
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let path_segments = path
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    let d = doc!(
        fields.path => path_str,
        fields.name => name,
        fields.name_prefix => name,
        fields.path_segments => path_segments,
        fields.content => content,
        fields.mtime => mtime,
        fields.size => size,
    );
    writer
        .add_document(d)
        .map_err(|e| AppError::Search(e.to_string()))?;
    Ok(())
}

/// Delete the document with this path (tantivy deletion is by term).
fn delete_path_term(writer: &IndexWriter, fields: SearchFields, path: &Path) {
    let term = Term::from_field_text(fields.path, &path.to_string_lossy());
    writer.delete_term(term);
}

/// Bump the per-reason skip counter.
fn count_skip(progress: &mut SearchIndexProgress, reason: SkipReason) {
    match reason {
        SkipReason::Size => progress.skipped_size += 1,
        SkipReason::NonUtf8 => progress.skipped_non_utf8 += 1,
        SkipReason::Binary => progress.skipped_binary += 1,
    }
}

/// Stamp the elapsed time and hand the progress to the sink.
fn emit_progress(
    progress: &mut SearchIndexProgress,
    started: Instant,
    on_progress: &mut dyn FnMut(&SearchIndexProgress),
) {
    progress.elapsed_ms = started.elapsed().as_millis() as u64;
    on_progress(progress);
}

/// The index-side state a scan operates on (all borrowed; owned by the
/// indexer thread in production, by the test in unit tests).
pub struct ScanState<'a> {
    pub writer: &'a mut IndexWriter,
    pub reader: &'a IndexReader,
    pub fields: SearchFields,
    /// The index directory — never walked into (self-indexing guard).
    pub index_dir: &'a Path,
}

/// Run one incremental scan over `roots`.
///
/// 1. Load the committed index state (path → mtime+size).
/// 2. Walk the roots; for each eligible file: unchanged → skip, modified →
///    delete+re-add, new → add. Ineligible/IO outcomes update their counters.
/// 3. Delete every path still unvisited (deleted from disk, or renamed to a
///    non-target extension).
/// 4. Commit and mark the scan complete.
///
/// `on_progress` is called at phase transitions and every PROGRESS_EVERY
/// target files; the caller decides what to do with each snapshot (in
/// production: update shared status + emit `search://progress`). The
/// returned snapshot is the final one. On a failed commit the
/// `total_indexed` / `last_scan_completed` fields are left at zero/None —
/// the production sink carries the previous values forward in that case
/// (the atomic commit leaves the old state intact).
pub fn run_scan(
    state: &mut ScanState<'_>,
    roots: &[PathBuf],
    stop_flag: &AtomicBool,
    settings: &Settings,
    on_progress: &mut dyn FnMut(&SearchIndexProgress),
) -> SearchIndexProgress {
    let started = Instant::now();
    // `SearchFields` and `&Path` are Copy; `writer`/`reader` stay behind
    // `state` (disjoint field borrows, no move needed).
    let fields = state.fields;
    let index_dir = state.index_dir;

    // See the last committed state before loading it.
    let _ = state.reader.reload();
    let existing = load_existing_index(state.reader, fields);
    let mut seen: HashSet<PathBuf> = existing.keys().cloned().collect();
    // Files that were unreadable during this scan (transient EACCES,
    // vanished mid-walk): their existing docs are kept, so they must be
    // excluded from the end-of-scan deletion pass.
    let mut unreadable: HashSet<PathBuf> = HashSet::new();

    let config = ScanConfig {
        roots: roots.to_vec(),
        index_dir: index_dir.to_path_buf(),
        max_size_bytes: settings.search_max_file_size_kb as u64 * 1024,
        include_hidden: settings.search_include_hidden,
        extra_excludes: settings.search_exclude_dirs.clone(),
        path_prefixes: walker::excluded_path_prefixes(),
    };
    let excluded = walker::build_excluded_names(&config.extra_excludes);

    let mut progress = SearchIndexProgress {
        phase: SearchIndexPhase::Scanning,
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
        total_indexed: 0,
        last_scan_completed: None,
        error_message: None,
    };
    emit_progress(&mut progress, started, on_progress);

    for root in &config.roots {
        if stop_flag.load(Ordering::Relaxed) {
            break;
        }
        progress.current_dir = Some(root.clone());
        for entry in WalkDir::new(root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| !walker::should_skip_dir(e, &config, &excluded))
        {
            if stop_flag.load(Ordering::Relaxed) {
                break;
            }
            let entry = match entry {
                Ok(e) => e,
                Err(_) => {
                    progress.errors += 1;
                    continue;
                }
            };
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            match walker::check_eligible_and_read(path, &config) {
                ReadOutcome::NotTarget => {}
                ReadOutcome::Io => {
                    progress.errors += 1;
                    unreadable.insert(path.to_path_buf());
                }
                ReadOutcome::Skipped(reason) => {
                    count_skip(&mut progress, reason);
                    // A previously indexed file that is now ineligible
                    // (grew past the cap, became binary, …) is dropped.
                    if seen.remove(path) {
                        delete_path_term(state.writer, fields, path);
                        progress.removed += 1;
                    }
                }
                ReadOutcome::Eligible {
                    content,
                    size,
                    mtime,
                } => {
                    progress.scanned += 1;
                    let path_buf = path.to_path_buf();
                    match existing.get(&path_buf) {
                        Some(&(emtime, esize)) if emtime == mtime && esize == size => {
                            // Unchanged — keep the existing doc.
                            let _ = seen.remove(&path_buf);
                        }
                        Some(_) => {
                            delete_path_term(state.writer, fields, path);
                            let _ = seen.remove(&path_buf);
                            if add_document(state.writer, fields, path, &content, size, mtime)
                                .is_ok()
                            {
                                progress.updated += 1;
                            } else {
                                progress.errors += 1;
                            }
                        }
                        None => {
                            if add_document(state.writer, fields, path, &content, size, mtime)
                                .is_ok()
                            {
                                progress.added += 1;
                            } else {
                                progress.errors += 1;
                            }
                        }
                    }
                    // Emit only when a target file crosses a threshold —
                    // the overwhelming majority of whole-disk entries are
                    // NotTarget and must not re-trigger emits.
                    if progress.scanned.is_multiple_of(PROGRESS_EVERY) {
                        emit_progress(&mut progress, started, on_progress);
                    }
                }
            }
        }
    }

    // Deletion detection: every path still in `seen` vanished from the walk
    // (deleted from disk, or renamed to a non-target extension). Unreadable
    // files are kept (their docs may be stale, but dropping them on a
    // transient I/O error would be worse).
    for path in &seen {
        if unreadable.contains(path) {
            continue;
        }
        delete_path_term(state.writer, fields, path);
        progress.removed += 1;
    }

    // Commit, then mark the scan complete.
    progress.phase = SearchIndexPhase::Committing;
    emit_progress(&mut progress, started, on_progress);
    match state.writer.commit() {
        Ok(_) => {
            let _ = state.reader.reload();
            progress.phase = SearchIndexPhase::Ready;
            progress.total_indexed = state.reader.searcher().num_docs();
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .ok();
            progress.last_scan_completed = now.and_then(|d| {
                chrono::DateTime::from_timestamp(d.as_secs() as i64, 0).map(|dt| dt.to_rfc3339())
            });
        }
        Err(e) => {
            // Atomic commit: the previous state is intact.
            progress.phase = SearchIndexPhase::Error;
            progress.error_message = Some(e.to_string());
            log::error!("search index commit failed: {e}");
        }
    }
    emit_progress(&mut progress, started, on_progress);
    progress
}

/// Production progress sink: mirror snapshots into the shared status and
/// emit `search://progress`.
///
/// A failed commit leaves `total_indexed`/`last_scan_completed` zero/None in
/// the snapshot (the atomic commit keeps the old state intact), so for all
/// non-Ready phases those two fields are carried forward from the previous
/// status.
fn production_sink(
    app: AppHandle,
    status: Arc<RwLock<SearchIndexProgress>>,
) -> impl FnMut(&SearchIndexProgress) {
    move |p: &SearchIndexProgress| {
        let mut payload = p.clone();
        let mut s = status.write();
        if p.phase != SearchIndexPhase::Ready {
            payload.total_indexed = s.total_indexed;
            payload.last_scan_completed = s.last_scan_completed.clone();
        }
        *s = payload.clone();
        let _ = app.emit(crate::search::SEARCH_PROGRESS_EVENT, &payload);
    }
}

/// Everything the indexer thread needs for its lifetime. Constructed once
/// in [`crate::search::init_search`]; the `IndexWriter` moves here (it is
/// `Send` but not `Sync`, so it must not be shared).
pub struct IndexerContext {
    pub writer: IndexWriter,
    pub reader: IndexReader,
    pub fields: SearchFields,
    pub app: AppHandle,
    pub status: Arc<RwLock<SearchIndexProgress>>,
    pub stop_flag: Arc<AtomicBool>,
    /// Where the index lives on disk (self-indexing guard for the walk).
    pub index_dir: PathBuf,
    pub config_dir: PathBuf,
}

/// The indexer thread's main loop: waits for commands (or a periodic
/// rescan timeout), runs scans, and coalesces duplicate commands.
pub fn indexer_loop(cmd_rx: std::sync::mpsc::Receiver<IndexerCommand>, mut ctx: IndexerContext) {
    loop {
        // Settings are re-read every iteration (cheap JSON read) so the user
        // can change the rescan interval without a restart.
        let settings = config::load(&ctx.config_dir);
        let interval = Duration::from_secs(settings.search_rescan_interval_min as u64 * 60);
        let cmd = match cmd_rx.recv_timeout(interval) {
            Ok(cmd) => cmd,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                // The automatic rescan respects the disable flag; explicit
                // commands sent over the channel always work.
                if !settings.search_enabled {
                    continue;
                }
                IndexerCommand::StartScan
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                let _ = ctx.writer.commit();
                return;
            }
        };

        // Coalesce pending commands: Stop wins; Reindex beats StartScan.
        let mut effective = cmd;
        while let Ok(next) = cmd_rx.try_recv() {
            match next {
                IndexerCommand::Stop => {
                    effective = IndexerCommand::Stop;
                    break;
                }
                IndexerCommand::Reindex if !matches!(effective, IndexerCommand::Stop) => {
                    effective = IndexerCommand::Reindex;
                }
                // Reindex while Stop is pending, or plain StartScan: no-op.
                IndexerCommand::Reindex | IndexerCommand::StartScan => {}
            }
        }

        match effective {
            IndexerCommand::StartScan => {
                ctx.stop_flag.store(false, Ordering::Relaxed);
                let mut sink = production_sink(ctx.app.clone(), ctx.status.clone());
                run_scan(
                    &mut ScanState {
                        writer: &mut ctx.writer,
                        reader: &ctx.reader,
                        fields: ctx.fields,
                        index_dir: &ctx.index_dir,
                    },
                    &tree::fs_roots(),
                    &ctx.stop_flag,
                    &settings,
                    &mut sink,
                );
            }
            IndexerCommand::Reindex => {
                ctx.stop_flag.store(false, Ordering::Relaxed);
                // Clear the index, then rebuild from scratch.
                let _ = ctx.writer.delete_all_documents();
                if let Err(e) = ctx.writer.commit() {
                    log::error!("search reindex clear failed: {e}");
                    // Discard the pending delete_all_documents so the
                    // subsequent run_scan does a safe incremental scan
                    // against the last committed state, rather than
                    // silently wiping the index.
                    let _ = ctx.writer.rollback();
                }
                let mut sink = production_sink(ctx.app.clone(), ctx.status.clone());
                run_scan(
                    &mut ScanState {
                        writer: &mut ctx.writer,
                        reader: &ctx.reader,
                        fields: ctx.fields,
                        index_dir: &ctx.index_dir,
                    },
                    &tree::fs_roots(),
                    &ctx.stop_flag,
                    &settings,
                    &mut sink,
                );
            }
            IndexerCommand::Stop => {
                ctx.stop_flag.store(true, Ordering::Relaxed);
                let _ = ctx.writer.commit();
                return;
            }
        }
    }
}

/// Join `thread`, giving up after `timeout` (the thread is then detached).
/// Used on app exit so a stuck file read cannot hang the shutdown.
pub fn join_with_timeout(thread: std::thread::JoinHandle<()>, timeout: Duration) {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = thread.join();
        let _ = tx.send(());
    });
    let _ = rx.recv_timeout(timeout);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tantivy::collector::Count;
    use tantivy::query::TermQuery;
    use tantivy::schema::IndexRecordOption;

    /// One tempdir holding a root tree to scan and the on-disk index.
    struct Fixture {
        _dir: tempfile::TempDir,
        root: PathBuf,
        index_dir: PathBuf,
        _index: Index,
        writer: IndexWriter,
        reader: IndexReader,
        fields: SearchFields,
    }

    fn setup() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        let index_dir = dir.path().join("index");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&index_dir).unwrap();

        let schema = crate::search::schema::build_schema();
        let index = open_or_create_index(&index_dir, &schema).unwrap();
        crate::search::schema::register_tokenizers(&index);
        let fields = crate::search::schema::extract_fields(&index.schema()).unwrap();
        let writer = index.writer(15_000_000).unwrap();
        let reader = index.reader().unwrap();

        Fixture {
            _dir: dir,
            root,
            index_dir,
            _index: index,
            writer,
            reader,
            fields,
        }
    }

    /// Drive one scan over the fixture root, recording every progress
    /// snapshot handed to the sink.
    fn scan(fx: &mut Fixture, snapshots: &mut Vec<SearchIndexProgress>) -> SearchIndexProgress {
        let stop = Arc::new(AtomicBool::new(false));
        let mut sink = |p: &SearchIndexProgress| {
            snapshots.push(p.clone());
        };
        let settings = Settings::default();
        run_scan(
            &mut ScanState {
                writer: &mut fx.writer,
                reader: &fx.reader,
                fields: fx.fields,
                index_dir: &fx.index_dir,
            },
            std::slice::from_ref(&fx.root),
            &stop,
            &settings,
            &mut sink,
        )
    }

    /// Number of documents containing `word` (as a token) in the content.
    fn content_hits(fx: &Fixture, word: &str) -> usize {
        let searcher = fx.reader.searcher();
        let q = TermQuery::new(
            Term::from_field_text(fx.fields.content, word),
            IndexRecordOption::Basic,
        );
        searcher.search(&q, &Count).unwrap()
    }

    /// Number of documents with exactly this path.
    fn path_hits(fx: &Fixture, path: &str) -> usize {
        let searcher = fx.reader.searcher();
        let q = TermQuery::new(
            Term::from_field_text(fx.fields.path, path),
            IndexRecordOption::Basic,
        );
        searcher.search(&q, &Count).unwrap()
    }

    #[test]
    fn test_new_file_detected() {
        let mut fx = setup();
        let mut snaps = vec![];
        let p = scan(&mut fx, &mut snaps);
        assert_eq!(p.added, 0);
        assert_eq!(p.phase, SearchIndexPhase::Ready);
        assert!(!snaps.is_empty(), "progress snapshots must be emitted");

        fs::write(fx.root.join("alpha.md"), "zebra unique word").unwrap();
        let p = scan(&mut fx, &mut snaps);
        assert_eq!(p.added, 1);
        assert_eq!(content_hits(&fx, "zebra"), 1);
    }

    #[test]
    fn test_incremental_skip_unchanged() {
        let mut fx = setup();
        fs::write(fx.root.join("a.md"), "hello world").unwrap();
        let mut snaps = vec![];
        let p1 = scan(&mut fx, &mut snaps);
        assert_eq!(p1.added, 1);

        let p2 = scan(&mut fx, &mut snaps);
        assert_eq!(p2.added, 0, "unchanged file must not be re-added");
        assert_eq!(p2.updated, 0, "unchanged file must not be re-indexed");
        assert_eq!(p2.scanned, 1);
        assert_eq!(path_hits(&fx, &fx.root.join("a.md").to_string_lossy()), 1);
    }

    #[test]
    fn test_incremental_update_on_mtime() {
        let mut fx = setup();
        let p = fx.root.join("a.md");
        fs::write(&p, "original content").unwrap();
        let mut snaps = vec![];
        let p1 = scan(&mut fx, &mut snaps);
        assert_eq!(p1.added, 1);

        // Modify the content (different length → different size) and bump
        // the mtime explicitly so the test does not depend on clock
        // granularity.
        fs::write(&p, "changed content with a brand new unique word").unwrap();
        let when = std::time::SystemTime::now();
        fs::File::open(&p).unwrap().set_modified(when).unwrap();

        let p2 = scan(&mut fx, &mut snaps);
        assert_eq!(p2.updated, 1);
        assert_eq!(p2.added, 0);
        assert_eq!(
            content_hits(&fx, "brand"),
            1,
            "new content must be searchable"
        );
        assert_eq!(content_hits(&fx, "original"), 0, "old content must be gone");
        // Delete-then-add must not leave a duplicate for the same path.
        assert_eq!(path_hits(&fx, &p.to_string_lossy()), 1);
    }

    #[test]
    fn test_deletion_detection() {
        let mut fx = setup();
        let p = fx.root.join("gone.md");
        fs::write(&p, "doomed content").unwrap();
        let mut snaps = vec![];
        let p1 = scan(&mut fx, &mut snaps);
        assert_eq!(p1.added, 1);

        fs::remove_file(&p).unwrap();
        let p2 = scan(&mut fx, &mut snaps);
        assert_eq!(p2.removed, 1);
        assert_eq!(path_hits(&fx, &p.to_string_lossy()), 0);
        assert_eq!(content_hits(&fx, "doomed"), 0);
    }

    #[test]
    fn test_full_reindex() {
        let mut fx = setup();
        fs::write(fx.root.join("a.md"), "alpha content").unwrap();
        fs::write(fx.root.join("b.md"), "beta content").unwrap();
        let mut snaps = vec![];
        let p1 = scan(&mut fx, &mut snaps);
        assert_eq!(p1.added, 2);

        // Reindex = clear the index, then scan everything again.
        fx.writer.delete_all_documents().unwrap();
        fx.writer.commit().unwrap();
        fx.reader.reload().unwrap();

        let p2 = scan(&mut fx, &mut snaps);
        assert_eq!(p2.added, 2, "full reindex re-adds every file");
        assert_eq!(p2.updated, 0);
        assert_eq!(p2.total_indexed, 2);
        assert_eq!(content_hits(&fx, "alpha"), 1);
        assert_eq!(content_hits(&fx, "beta"), 1);
    }

    #[test]
    fn test_reindex_clear_commit_failure_does_not_wipe_index() {
        // A failed clear-commit during Reindex must not leave a pending
        // delete_all_documents that would wipe the index when run_scan's
        // subsequent commit applies it. We can't easily force a commit
        // failure, so we test the rollback path directly: delete_all,
        // rollback, then an incremental scan must leave the index intact.
        let mut fx = setup();
        fs::write(fx.root.join("a.md"), "alpha content").unwrap();
        let mut snaps = vec![];
        let _ = scan(&mut fx, &mut snaps);
        assert_eq!(fx.reader.searcher().num_docs(), 1);

        // Simulate: clear fails, rollback is called, then incremental scan.
        let _ = fx.writer.delete_all_documents();
        let _ = fx.writer.rollback();
        let p = scan(&mut fx, &mut snaps);
        assert_eq!(p.added, 0, "unchanged files must not be re-added");
        assert_eq!(p.removed, 0, "nothing should be removed");
        assert_eq!(
            fx.reader.searcher().num_docs(),
            1,
            "index must still have the doc"
        );
    }
}
