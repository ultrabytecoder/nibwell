//! Search commands backed by the tantivy index.

use crate::config::{self, Settings};
use crate::errors::{AppError, AppResult};
use crate::search::{IndexerCommand, SearchIndexPhase, SearchIndexProgress, execute_search};
use crate::state::AppState;
use crate::types::SearchResult;
use parking_lot::RwLock;
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};

/// Upper bound for the `limit` parameter of `search_query`.
const MAX_QUERY_LIMIT: u32 = 200;
/// Default result count for `search_query`.
const DEFAULT_QUERY_LIMIT: u32 = 50;

/// Search the whole-disk .md/.txt index.
///
/// Returns up to `limit` (default 50, max 200) results, ranked with name
/// matches above path matches, which rank above content matches. When the
/// index is stale relative to the configured rescan interval, a background
/// rescan is triggered; the results returned are from the current committed
/// state.
#[tauri::command]
pub fn search_query(
    query: String,
    limit: Option<u32>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Vec<SearchResult>> {
    // Clone out everything the query needs; the state lock is released
    // before searching so other commands are not blocked.
    let (reader, fields, analyzers, status, cmd_tx) = {
        let guard = state.search.lock();
        let h = guard
            .as_ref()
            .ok_or_else(|| AppError::Search("Search index not initialized".into()))?;
        (
            h.reader.clone(),
            h.fields,
            h.analyzers.clone(),
            h.status.clone(),
            h.cmd_tx.clone(),
        )
    };

    // The very first build has no usable state yet — tell the UI to wait
    // instead of returning empty results that look like "no matches".
    {
        let prog = status.read();
        if prog.phase == SearchIndexPhase::Scanning && prog.total_indexed == 0 {
            return Err(AppError::Search(
                "Search index is building. Please wait…".into(),
            ));
        }
    }

    let limit = limit
        .unwrap_or(DEFAULT_QUERY_LIMIT)
        .clamp(1, MAX_QUERY_LIMIT) as usize;
    let results = execute_search(&query, &reader, &fields, &analyzers, limit)?;

    // Trigger a background rescan when the committed state is stale.
    maybe_rescan_if_stale(&app, &status, &cmd_tx);

    Ok(results)
}

/// The staleness decision, isolated for unit testing: rescan when search
/// is enabled and the last committed scan is older than the configured
/// interval (or has never happened).
fn should_rescan(
    settings: &Settings,
    last_scan_completed: Option<&str>,
    now: chrono::DateTime<chrono::Utc>,
) -> bool {
    if !settings.search_enabled {
        return false;
    }
    let interval_secs = settings.search_rescan_interval_min as u64 * 60;
    match last_scan_completed {
        None => true,
        Some(ts) => chrono::DateTime::parse_from_rfc3339(ts)
            .ok()
            .and_then(|dt| {
                let age = now.signed_duration_since(dt.with_timezone(&chrono::Utc));
                u64::try_from(age.num_seconds())
                    .ok()
                    .map(|s| s > interval_secs)
            })
            .unwrap_or(false),
    }
}

/// Send `StartScan` when enabled and the last committed scan is stale.
fn maybe_rescan_if_stale(
    app: &AppHandle,
    status: &Arc<RwLock<SearchIndexProgress>>,
    cmd_tx: &std::sync::mpsc::Sender<IndexerCommand>,
) {
    let config_dir = match app.path().app_config_dir() {
        Ok(d) => d,
        Err(_) => return,
    };
    let settings = config::load(&config_dir);
    let last = status.read().last_scan_completed.clone();
    if should_rescan(&settings, last.as_deref(), chrono::Utc::now()) {
        let _ = cmd_tx.send(IndexerCommand::StartScan);
    }
}

/// Get the current search index status/progress.
#[tauri::command]
pub fn search_status(state: State<'_, AppState>) -> AppResult<SearchIndexProgress> {
    let guard = state.search.lock();
    let h = guard
        .as_ref()
        .ok_or_else(|| AppError::Search("Search index not initialized".into()))?;
    Ok(h.status.read().clone())
}

/// Trigger a full re-index (clears the index and rebuilds from scratch).
/// Returns immediately; progress arrives via `search://progress`.
#[tauri::command]
pub fn search_reindex(state: State<'_, AppState>) -> AppResult<()> {
    let guard = state.search.lock();
    let h = guard
        .as_ref()
        .ok_or_else(|| AppError::Search("Search index not initialized".into()))?;
    h.cmd_tx
        .send(IndexerCommand::Reindex)
        .map_err(|_| AppError::Search("Indexer thread has stopped".into()))?;
    Ok(())
}

/// Trigger an incremental scan (detect new/modified/deleted files).
/// Called when the search panel is first opened. No-op when the index is
/// not initialized.
#[tauri::command]
pub fn search_start_indexing(state: State<'_, AppState>) -> AppResult<()> {
    let guard = state.search.lock();
    if let Some(h) = guard.as_ref() {
        let _ = h.cmd_tx.send(IndexerCommand::StartScan);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rescan_when_never_scanned_and_enabled() {
        let s = Settings::default();
        assert!(should_rescan(&s, None, chrono::Utc::now()));
    }

    #[test]
    fn no_rescan_when_disabled() {
        let s = Settings {
            search_enabled: false,
            ..Settings::default()
        };
        assert!(!should_rescan(&s, None, chrono::Utc::now()));
    }

    #[test]
    fn rescan_when_last_scan_stale() {
        let s = Settings::default(); // 30 min interval
        let now = chrono::Utc::now();
        let stale = (now - chrono::Duration::minutes(45)).to_rfc3339();
        assert!(should_rescan(&s, Some(&stale), now));
    }

    #[test]
    fn no_rescan_when_last_scan_fresh() {
        let s = Settings::default();
        let now = chrono::Utc::now();
        let fresh = (now - chrono::Duration::minutes(5)).to_rfc3339();
        assert!(!should_rescan(&s, Some(&fresh), now));
    }

    #[test]
    fn no_rescan_on_unparseable_timestamp() {
        let s = Settings::default();
        assert!(!should_rescan(
            &s,
            Some("not-a-timestamp"),
            chrono::Utc::now()
        ));
    }
}
