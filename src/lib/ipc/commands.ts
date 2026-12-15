/** Typed wrappers around Tauri IPC commands. */

import { invoke } from "@tauri-apps/api/core";
import type {
  FileContent,
  FileMeta,
  FsEvent,
  SearchIndexProgress,
  SearchResult,
  TreeNode,
} from "./types";

/** Enumerate a single directory level (folders first, then files). */
export function listDir(path: string, showHidden = false): Promise<TreeNode[]> {
  return invoke<TreeNode[]>("list_dir", { path, showHidden });
}

/** Top-level filesystem roots for the tree panel. */
export function fsRoots(): Promise<string[]> {
  return invoke<string[]>("fs_roots");
}

/** Current user's home directory (null when undeterminable). */
export function homeDir(): Promise<string | null> {
  return invoke<string | null>("home_dir");
}

/** Does the path exist? */
export function fileExists(path: string): Promise<boolean> {
  return invoke<boolean>("file_exists", { path });
}

/** Read a text file (UTF-8). Rejects binary / non-UTF-8 files. */
export function readFile(path: string): Promise<FileContent> {
  return invoke<FileContent>("read_file", { path });
}

/** Atomic write. Returns new file metadata. */
export function writeFile(path: string, content: string): Promise<FileMeta> {
  return invoke<FileMeta>("write_file", { path, content });
}

export function createFile(path: string): Promise<void> {
  return invoke<void>("create_file", { path });
}

export function createDir(path: string): Promise<void> {
  return invoke<void>("create_dir", { path });
}

export function renameNode(oldPath: string, newPath: string): Promise<void> {
  return invoke<void>("rename_node", { oldPath, newPath });
}

export function deleteNode(path: string): Promise<void> {
  return invoke<void>("delete_node", { path });
}

export function getFileHash(path: string): Promise<string> {
  return invoke<string>("get_file_hash", { path });
}

/** Read a file as raw bytes (base64 over IPC → number array here). */
export function readFileBytes(path: string): Promise<number[]> {
  return invoke<number[]>("read_file_bytes", { path });
}

/**
 * Save image bytes to `{base_dir}/{uuid}.{ext}` (next to the document).
 * Returns the document-relative path to store in Markdown.
 *
 * `data` may be a `Uint8Array` (Tauri's IPC bridge serializes it to a
 * number array for the Rust `Vec<u8>`) or a plain number array.
 */
export function saveImage(
  baseDir: string,
  data: Uint8Array | number[],
  ext: string,
): Promise<string> {
  return invoke<string>("save_image", { baseDir, data, ext });
}

/**
 * Read the image from the OS clipboard, encode it as PNG, and save it to
 * `{baseDir}/{uuid}.png` (next to the document). Returns the
 * document-relative filename.
 *
 * Rejects with `{ kind: "ClipboardNoImage" }` when the clipboard holds no
 * image (empty or text-only); other failures reject with the normal
 * `{ kind, message }` AppError shape.
 */
export function saveClipboardImage(baseDir: string): Promise<string> {
  return invoke<string>("save_clipboard_image", { baseDir });
}

/**
 * Resolve a document-relative image path against the document dir.
 * Rejects absolute paths and paths escaping the dir.
 */
export function resolveImagePath(baseDir: string, relative: string): Promise<string> {
  return invoke<string>("resolve_image_path", { baseDir, relative });
}

/** Open a new terminal window with an interactive shell in the given directory. */
export function openConsole(dir: string): Promise<void> {
  return invoke<void>("open_console", { path: dir });
}

/** Start watching a directory (call when a folder is expanded). */
export function watchDir(path: string): Promise<void> {
  return invoke<void>("watch_dir", { path });
}

/** Stop watching a directory (call when a folder is collapsed). */
export function unwatchDir(path: string): Promise<void> {
  return invoke<void>("unwatch_dir", { path });
}

/** Event name for debounced filesystem change batches. */
export const FS_EVENT = "fs://changed";

/** Subscribe to debounced FS change events. Returns an unlisten function. */
export function onFsChanged(handler: (events: FsEvent[]) => void): Promise<() => void> {
  return import("@tauri-apps/api/event").then(({ listen }) =>
    listen<FsEvent[]>(FS_EVENT, (e) => handler(e.payload)),
  );
}

// --- search ---------------------------------------------------------------

/**
 * Search the whole-disk .md/.txt index. Name/path matches are ranked above
 * content-only matches.
 *
 * @param query  Raw search string (split on whitespace into terms).
 * @param limit  Max results (default 50, capped at 200).
 */
export function searchQuery(query: string, limit?: number): Promise<SearchResult[]> {
  return invoke<SearchResult[]>("search_query", { query, limit });
}

/** Get the current search index status/progress. */
export function searchStatus(): Promise<SearchIndexProgress> {
  return invoke<SearchIndexProgress>("search_status");
}

/** Trigger a full re-index (clears and rebuilds the index). */
export function searchReindex(): Promise<void> {
  return invoke<void>("search_reindex");
}

/** Trigger an incremental scan (detect new/modified/deleted files). */
export function searchStartIndexing(): Promise<void> {
  return invoke<void>("search_start_indexing");
}

/** Event name for search index progress updates. */
export const SEARCH_PROGRESS_EVENT = "search://progress";

/** Subscribe to search index progress events. Returns an unlisten function. */
export function onSearchProgress(
  handler: (progress: SearchIndexProgress) => void,
): Promise<() => void> {
  return import("@tauri-apps/api/event").then(({ listen }) =>
    listen<SearchIndexProgress>(SEARCH_PROGRESS_EVENT, (e) => handler(e.payload)),
  );
}

// --- settings -------------------------------------------------------------

export type ThemeMode = "light" | "dark" | "system";
export type LogLevel = "error" | "warn" | "info" | "debug" | "trace";

/** Application settings (mirrors the Rust `Settings` struct). */
export interface AppSettings {
  theme: ThemeMode;
  fontFamily: string;
  fontSize: number;
  tabSize: number;
  autosaveIntervalMs: number;
  showHiddenFiles: boolean;
  watchPolling: boolean;
  watchPollIntervalMs: number;
  largeFileThresholdKb: number;
  enableMath: boolean;
  enableFootnotes: boolean;
  autoUpdate: boolean;
  logLevel: LogLevel;
  language: string;
  /** Enable the global search index (whole-disk .md/.txt search). */
  searchEnabled: boolean;
  /** Maximum file size (KB) to index for search. */
  searchMaxFileSizeKb: number;
  /** Rescan interval in minutes for the search index. */
  searchRescanIntervalMin: number;
  /** Include hidden (dot-) directories in the search index. */
  searchIncludeHidden: boolean;
  /** Additional directory names to exclude from the search index. */
  searchExcludeDirs: string[];
  /** IDs of user-enabled plugins (local-trust opt-in). */
  enabledPlugins: string[];
}

/** A pending update announcement from the updater. */
export interface UpdateInfo {
  version: string;
  notes: string | null;
  date: string | null;
}

/** Load current settings (defaults when the file is missing). */
export function getSettings(): Promise<AppSettings> {
  return invoke<AppSettings>("get_settings");
}

/** Persist settings. */
export function setSettings(settings: AppSettings): Promise<void> {
  return invoke<void>("set_settings", { settings });
}

/** Check for a newer release. Resolves null when no update is available. */
export function checkForUpdates(): Promise<UpdateInfo | null> {
  return invoke<UpdateInfo | null>("check_for_updates");
}

// --- plugins --------------------------------------------------------------

export interface PluginSettingOption {
  label: string;
  value: string;
}

export interface PluginSettingSchema {
  key: string;
  label: string;
  type: "string" | "textarea" | "number" | "boolean" | "select";
  default?: unknown;
  description?: string;
  placeholder?: string;
  options?: PluginSettingOption[];
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  main: string;
  styles?: string;
  minAppVersion?: string;
  settings?: PluginSettingSchema[];
}

export interface PluginInfo {
  id: string;
  dir: string;
  manifest?: PluginManifest;
  error?: string;
}

export interface PluginHttpRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface PluginHttpResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: string;
}

/** Discover all installed plugins under `<app_config_dir>/plugins`. */
export function listPlugins(): Promise<PluginInfo[]> {
  return invoke<PluginInfo[]>("list_plugins");
}

/** Return `<app_config_dir>/plugins` (creates it if missing). */
export function getPluginsDir(): Promise<string> {
  return invoke<string>("get_plugins_dir");
}

/** Open `<app_config_dir>/plugins` in the OS file manager. */
export function openPluginsDir(): Promise<void> {
  return invoke<void>("open_plugins_dir");
}

/** Read persisted JSON data for a plugin. */
export function readPluginData(id: string): Promise<Record<string, unknown>> {
  return invoke<Record<string, unknown>>("read_plugin_data", { id });
}

/** Persist JSON data for a plugin. */
export function writePluginData(id: string, data: Record<string, unknown>): Promise<void> {
  return invoke<void>("write_plugin_data", { id, data });
}

/** Read optional CSS stylesheet declared in a plugin's manifest. */
export function readPluginCss(id: string): Promise<string | null> {
  return invoke<string | null>("read_plugin_css", { id });
}

/** Read the JavaScript entry module declared in a plugin's manifest. */
export function readPluginEntry(id: string): Promise<string> {
  return invoke<string>("read_plugin_entry", { id });
}

/** Execute an HTTP request from Rust on behalf of a plugin. */
export function pluginHttpRequest(req: PluginHttpRequest): Promise<PluginHttpResponse> {
  return invoke<PluginHttpResponse>("plugin_http_request", { req });
}
