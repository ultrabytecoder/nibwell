/**
 * Shared IPC types — mirror of the Rust types in `src-tauri/src/types.rs`.
 * Keep both sides in sync manually (no codegen yet).
 */

export interface TreeNode {
  /** Absolute path. */
  path: string;
  /** File or directory name (last path segment). */
  name: string;
  isDir: boolean;
  /** undefined = not yet loaded (lazy); [] = loaded, empty. */
  children?: TreeNode[] | null;
}

export interface FsEvent {
  path: string;
  kind: "created" | "modified" | "removed" | "renamed";
  oldPath?: string;
}

export interface FileMeta {
  size: number;
  /** Last modification time, ISO 8601 (UTC). */
  modified: string;
}

export interface FileContent {
  content: string;
  encoding: string;
  metadata: FileMeta;
}

/** How a file matched a global search. */
export type SearchMatchKind = "name" | "path" | "content";

/** A single global search result. */
export interface SearchResult {
  /** Absolute path to the file. */
  path: string;
  /** File name (last path component). */
  name: string;
  /** How the file matched the query. */
  matchKind: SearchMatchKind;
  /** Snippet text (content matches only). */
  snippet?: string;
  /** Line number of the first match, 1-based (content matches only). */
  line?: number;
  /** File size in bytes. */
  size: number;
  /** Last modification time, ISO 8601 (UTC). */
  modified: string;
}

/** Current phase of the search indexer. */
export type SearchIndexPhase = "idle" | "scanning" | "committing" | "ready" | "error";

/** Progress/status of the search index. */
export interface SearchIndexProgress {
  phase: SearchIndexPhase;
  /** Target (.md/.txt) files examined in the current scan. */
  scanned: number;
  /** New files added in the current scan. */
  added: number;
  /** Existing files re-indexed (content changed) in the current scan. */
  updated: number;
  /** Files removed from the index in the current scan. */
  removed: number;
  skippedSize: number;
  skippedNonUtf8: number;
  skippedBinary: number;
  /** Entries that caused I/O errors. */
  errors: number;
  /** Elapsed milliseconds since the current scan started. */
  elapsedMs: number;
  /** Root currently being walked. */
  currentDir?: string | null;
  /** Total documents currently in the index. */
  totalIndexed: number;
  /** ISO 8601 timestamp of the last completed scan (null if never). */
  lastScanCompleted?: string | null;
  /** Error message when phase is "error". */
  errorMessage?: string | null;
}
