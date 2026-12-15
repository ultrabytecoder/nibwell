/**
 * Global search state: query debouncing, results, indexer progress, and the
 * search→open-file flow. Page-lifetime singleton (created in the page,
 * torn down on page unmount): the search bar is always visible, and the
 * results overlay shows iff the query is non-empty and the bar is focused.
 */

import {
  onSearchProgress,
  searchQuery,
  searchReindex,
  searchStartIndexing,
  searchStatus,
} from "$lib/ipc/commands";
import type { SearchIndexProgress, SearchResult } from "$lib/ipc/types";

/** Debounce delay for search-as-you-type (milliseconds). */
const SEARCH_DEBOUNCE_MS = 300;
/** Result cap (the backend caps at 200; the panel is tuned for 50). */
export const RESULT_LIMIT = 50;
/** Status-load retries while the backend creates the index handle on its
 *  background init thread (it may not exist for the first moments after
 *  app start). */
const STATUS_INIT_RETRIES = 5;
/** Delay between `STATUS_INIT_RETRIES` (milliseconds). */
const STATUS_INIT_RETRY_MS = 500;

export class SearchStore {
  /** Current search query string. */
  query = $state("");
  /** Search results (ranked: name matches, then path, then content). */
  results = $state<SearchResult[]>([]);
  /** True while a search query is in flight. */
  searching = $state(false);
  /** Current indexer status/progress (null until the first status load). */
  progress = $state<SearchIndexProgress | null>(null);
  /** True when `searchStatus` failed (index not initialized). */
  unavailable = $state(false);
  /** Keyboard-selected result index. */
  selectedIndex = $state(0);

  /** Whether the bar's input currently has focus. */
  focused = $state(false);

  /** Monotonic counter — incremented to request focus from outside the bar.
   *  A counter (not a boolean) so two consecutive requests both re-trigger
   *  the bar's focus `$effect`. */
  focusRequest = $state(0);

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private unlistenProgress: (() => void) | null = null;
  /** Set by `destroy()`; the `init()` retry loop checks it between sleeps so
   *  a store torn down mid-init does not keep retrying or mutate itself. */
  private destroyed = false;

  /** The results overlay is shown iff the query is non-empty AND the bar
   *  input is focused. Blur (clicking the editor, opening another overlay)
   *  hides the overlay; the query text stays in the bar. */
  get overlayVisible(): boolean {
    return this.query.trim() !== "" && this.focused;
  }

  /** Request that the bar focus its input and select the text.
   *  Called by the Ctrl+Shift+F shortcut. */
  requestFocus(): void {
    this.focusRequest++;
  }

  /** Whether the index can answer queries (first build finished, no error). */
  get indexReady(): boolean {
    if (this.unavailable) return false;
    const p = this.progress;
    if (!p) return false;
    // "error" and "idle" never serve queries — the panel shows the
    // not-ready state with a Re-index/Retry affordance instead.
    if (p.phase === "error" || p.phase === "idle") return false;
    return p.phase !== "scanning" || p.totalIndexed > 0;
  }

  /** Whether an initial index build is in progress. */
  get indexBuilding(): boolean {
    if (!this.progress) return false;
    return this.progress.phase === "scanning" && this.progress.totalIndexed === 0;
  }

  /** Initialize: load status (retrying briefly while the backend creates the
   *  index handle on its background init thread), subscribe to progress, and
   *  kick off a scan when the index is idle or ready. */
  async init(): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        this.progress = await searchStatus();
        break;
      } catch {
        // The backend creates the index handle on a background thread at app
        // start, so the first status load can race it. Retry briefly, then
        // fall back to the "not ready" state with a re-index affordance
        // instead of a broken panel.
        if (attempt >= STATUS_INIT_RETRIES) {
          this.unavailable = true;
          return;
        }
        await new Promise((r) => setTimeout(r, STATUS_INIT_RETRY_MS));
        if (this.destroyed) return;
      }
    }
    if (this.destroyed) return;
    this.unlistenProgress = await onSearchProgress((p) => {
      this.progress = p;
    });
    if (this.progress.phase === "idle" || this.progress.phase === "ready") {
      void searchStartIndexing();
    }
  }

  /** Update the query (debounced). Called on every input change. */
  setQuery(q: string): void {
    this.query = q;
    this.selectedIndex = 0;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (q.trim().length === 0) {
      this.results = [];
      this.searching = false;
      return;
    }
    this.searching = true;
    this.debounceTimer = setTimeout(() => {
      void this.executeSearch();
    }, SEARCH_DEBOUNCE_MS);
  }

  /** Execute the search query immediately (after debounce). */
  private async executeSearch(): Promise<void> {
    if (this.query.trim().length === 0) return;
    try {
      this.results = await searchQuery(this.query, RESULT_LIMIT);
    } catch (e) {
      // "Index is building…" and IPC failures both land here; the panel
      // shows the empty state (progress text explains the building case).
      console.error("search failed", e);
      this.results = [];
    } finally {
      this.searching = false;
    }
  }

  /** Trigger a full re-index. */
  async reindex(): Promise<void> {
    try {
      await searchReindex();
    } catch (e) {
      console.error("reindex failed", e);
    }
  }

  /** Move selection up/down (clamped). */
  moveSelection(delta: number): void {
    if (this.results.length === 0) return;
    this.selectedIndex = Math.max(0, Math.min(this.selectedIndex + delta, this.results.length - 1));
  }

  /** The currently selected result (null when the list is empty). */
  get selectedResult(): SearchResult | null {
    return this.results[this.selectedIndex] ?? null;
  }

  /** Cleanup: mark destroyed (stops the `init()` retry loop), unsubscribe
   *  from events, clear timers. */
  destroy(): void {
    this.destroyed = true;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.unlistenProgress) this.unlistenProgress();
  }
}
