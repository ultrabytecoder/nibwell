import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("$lib/ipc/commands", () => ({
  searchQuery: vi.fn(async () => []),
  searchStatus: vi.fn(async () => {
    throw new Error("not initialized");
  }),
  searchReindex: vi.fn(async () => undefined),
  searchStartIndexing: vi.fn(async () => undefined),
  onSearchProgress: vi.fn(async () => () => undefined),
  SEARCH_PROGRESS_EVENT: "search://progress",
}));

import { searchQuery, searchStartIndexing, searchStatus } from "$lib/ipc/commands";
import { RESULT_LIMIT, SearchStore } from "$lib/stores/search.svelte";
import type { SearchIndexProgress, SearchResult } from "$lib/ipc/types";

const mockedQuery = vi.mocked(searchQuery);
const mockedStatus = vi.mocked(searchStatus);
const mockedStartIndexing = vi.mocked(searchStartIndexing);

function fakeResult(path: string): SearchResult {
  return {
    path,
    name: path.split("/").pop() ?? path,
    matchKind: "content",
    snippet: "the quick brown fox",
    line: 3,
    size: 120,
    modified: "2026-01-01T00:00:00Z",
  };
}

function fakeProgress(overrides: Partial<SearchIndexProgress> = {}): SearchIndexProgress {
  return {
    phase: "ready",
    scanned: 10,
    added: 2,
    updated: 1,
    removed: 0,
    skippedSize: 0,
    skippedNonUtf8: 0,
    skippedBinary: 0,
    errors: 0,
    elapsedMs: 100,
    currentDir: null,
    totalIndexed: 10,
    lastScanCompleted: "2026-01-01T00:00:00Z",
    errorMessage: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  mockedQuery.mockClear();
  mockedStatus.mockClear();
  mockedStartIndexing.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SearchStore debounce", () => {
  it("does not query immediately; queries after 300ms", async () => {
    const store = new SearchStore();
    store.setQuery("hello");
    expect(mockedQuery).not.toHaveBeenCalled();
    expect(store.searching).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(mockedQuery).toHaveBeenCalledTimes(1);
    expect(mockedQuery).toHaveBeenCalledWith("hello", RESULT_LIMIT);
    await vi.advanceTimersByTimeAsync(1000);
    // No further calls (results resolved with the mock's []).
    expect(mockedQuery).toHaveBeenCalledTimes(1);
  });

  it("coalesces rapid typing into a single query", async () => {
    const store = new SearchStore();
    store.setQuery("h");
    await vi.advanceTimersByTimeAsync(100);
    store.setQuery("he");
    await vi.advanceTimersByTimeAsync(100);
    store.setQuery("hel");
    await vi.advanceTimersByTimeAsync(300);
    expect(mockedQuery).toHaveBeenCalledTimes(1);
    expect(mockedQuery).toHaveBeenCalledWith("hel", RESULT_LIMIT);
  });

  it("clears results immediately on an empty query, no debounce", async () => {
    const store = new SearchStore();
    mockedQuery.mockResolvedValueOnce([fakeResult("/a/b.md")]);
    store.setQuery("b");
    await vi.advanceTimersByTimeAsync(300);
    expect(store.results).toHaveLength(1);

    mockedQuery.mockClear();
    store.setQuery("");
    // Synchronous clear — no timer wait.
    expect(store.results).toEqual([]);
    expect(store.searching).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mockedQuery).not.toHaveBeenCalled();
  });
});

describe("SearchStore selection", () => {
  it("moves and clamps the selection", () => {
    const store = new SearchStore();
    store.results = [fakeResult("/a.md"), fakeResult("/b.md"), fakeResult("/c.md")];
    expect(store.selectedIndex).toBe(0);
    store.moveSelection(1);
    expect(store.selectedIndex).toBe(1);
    store.moveSelection(1);
    expect(store.selectedIndex).toBe(2);
    store.moveSelection(1); // clamps at the last result
    expect(store.selectedIndex).toBe(2);
    store.moveSelection(-1);
    expect(store.selectedIndex).toBe(1);
    store.moveSelection(-1);
    expect(store.selectedIndex).toBe(0);
    store.moveSelection(-1); // clamps at 0
    expect(store.selectedIndex).toBe(0);
    expect(store.selectedResult?.path).toBe("/a.md");
  });

  it("is a no-op with no results", () => {
    const store = new SearchStore();
    store.moveSelection(1);
    expect(store.selectedIndex).toBe(0);
    expect(store.selectedResult).toBeNull();
  });
});

describe("SearchStore init (background backend init)", () => {
  it("retries the status load until the backend handle exists", async () => {
    const store = new SearchStore();
    const ready = fakeProgress();
    mockedStatus
      .mockRejectedValueOnce(new Error("not initialized"))
      .mockRejectedValueOnce(new Error("not initialized"))
      .mockResolvedValueOnce(ready);

    const p = store.init();
    await vi.advanceTimersByTimeAsync(500);
    expect(store.unavailable).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    await p;
    expect(mockedStatus).toHaveBeenCalledTimes(3);
    expect(store.progress).toEqual(ready);
    // A ready index kicks off a scan via the existing command.
    expect(mockedStartIndexing).toHaveBeenCalledTimes(1);
    store.destroy();
  });

  it("gives up and marks unavailable after exhausting retries", async () => {
    const store = new SearchStore();
    // The base mock rejects forever.
    const p = store.init();
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(500);
    }
    await p;
    // 1 initial load + 5 retries.
    expect(mockedStatus).toHaveBeenCalledTimes(6);
    expect(store.unavailable).toBe(true);
    expect(store.progress).toBeNull();
    expect(mockedStartIndexing).not.toHaveBeenCalled();
    store.destroy();
  });

  it("stops retrying if destroyed while the backend initializes", async () => {
    const store = new SearchStore();
    const p = store.init();
    await vi.advanceTimersByTimeAsync(500);
    store.destroy();
    await vi.advanceTimersByTimeAsync(5000);
    // The in-flight init promise must settle, not hang.
    await p;
    // One initial load + one retry attempt started; the sleep that followed
    // observed the destroyed flag and returned.
    expect(mockedStatus).toHaveBeenCalledTimes(2);
    expect(store.unavailable).toBe(false);
  });
});

describe("SearchStore index readiness", () => {
  it("is not ready while the first build is scanning", () => {
    const store = new SearchStore();
    store.progress = fakeProgress({
      phase: "scanning",
      totalIndexed: 0,
      scanned: 1234,
    });
    expect(store.indexReady).toBe(false);
    expect(store.indexBuilding).toBe(true);
  });

  it("is ready once a scan has completed", () => {
    const store = new SearchStore();
    store.progress = fakeProgress({ phase: "ready", totalIndexed: 42 });
    expect(store.indexReady).toBe(true);
    expect(store.indexBuilding).toBe(false);
  });

  it("is not ready when the index errored (Retry state)", () => {
    const store = new SearchStore();
    store.progress = fakeProgress({
      phase: "error",
      totalIndexed: 42,
      errorMessage: "Commit failed: disk full",
    });
    expect(store.indexReady).toBe(false);
    expect(store.indexBuilding).toBe(false);
  });

  it("is not ready while idle (e.g. search disabled, never scanned)", () => {
    const store = new SearchStore();
    store.progress = fakeProgress({ phase: "idle", totalIndexed: 0 });
    expect(store.indexReady).toBe(false);
    expect(store.indexBuilding).toBe(false);
  });

  it("is unavailable when the status load failed", () => {
    const store = new SearchStore();
    store.unavailable = true;
    expect(store.indexReady).toBe(false);
  });
});

describe("SearchStore overlay visibility", () => {
  it("overlayVisible is true when query is non-empty and focused", () => {
    const store = new SearchStore();
    store.query = "hello";
    store.focused = true;
    expect(store.overlayVisible).toBe(true);
  });

  it("overlayVisible is false when query is empty", () => {
    const store = new SearchStore();
    store.focused = true;
    store.query = "";
    expect(store.overlayVisible).toBe(false);
  });

  it("overlayVisible is false when not focused", () => {
    const store = new SearchStore();
    store.query = "hello";
    store.focused = false;
    expect(store.overlayVisible).toBe(false);
  });

  it("requestFocus increments focusRequest", () => {
    const store = new SearchStore();
    expect(store.focusRequest).toBe(0);
    store.requestFocus();
    expect(store.focusRequest).toBe(1);
    store.requestFocus();
    expect(store.focusRequest).toBe(2);
  });

  it("setQuery('') hides the overlay (query empty + focused)", () => {
    const store = new SearchStore();
    store.query = "hello";
    store.focused = true;
    expect(store.overlayVisible).toBe(true);
    store.setQuery("");
    expect(store.overlayVisible).toBe(false);
    expect(store.query).toBe("");
    expect(store.results).toEqual([]);
  });
});

describe("IPC type round-trip (camelCase)", () => {
  it("SearchResult survives JSON round-trip with camelCase keys", () => {
    const r: SearchResult = {
      path: "/home/u/notes.md",
      name: "notes.md",
      matchKind: "content",
      snippet: "hello world",
      line: 7,
      size: 2048,
      modified: "2026-01-02T03:04:05Z",
    };
    const back: SearchResult = JSON.parse(JSON.stringify(r));
    expect(back).toEqual(r);
    expect(back.matchKind).toBe("content");
    expect(Object.keys(back).sort()).toEqual(
      ["line", "matchKind", "modified", "name", "path", "size", "snippet"].sort(),
    );

    // Optional fields absent (name-match result) still round-trip.
    const minimal: SearchResult = {
      path: "/x.md",
      name: "x.md",
      matchKind: "name",
      size: 1,
      modified: "2026-01-02T03:04:05Z",
    };
    const back2: SearchResult = JSON.parse(JSON.stringify(minimal));
    expect(back2).toEqual(minimal);
    expect(back2.snippet).toBeUndefined();
    expect(back2.line).toBeUndefined();
  });

  it("SearchIndexProgress survives JSON round-trip with camelCase keys", () => {
    const p = fakeProgress({
      phase: "scanning",
      currentDir: "/home/u",
      lastScanCompleted: null,
      errorMessage: null,
    });
    const back: SearchIndexProgress = JSON.parse(JSON.stringify(p));
    expect(back).toEqual(p);
    expect(back.skippedNonUtf8).toBe(0);
    expect(back.lastScanCompleted).toBeNull();
  });
});
