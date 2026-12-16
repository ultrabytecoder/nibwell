import { readFile, writeFile } from "$lib/ipc/commands";
import { save as dialogSave } from "@tauri-apps/plugin-dialog";
import { Store } from "@tauri-apps/plugin-store";
import type { Node as PmNode } from "@tiptap/pm/model";
import type { FileContent, FileMeta, FsEvent } from "$lib/ipc/types";
import { toasts } from "$lib/stores/toast.svelte";
import { classifyFile, type FileKind } from "$lib/utils/file-kind";
import { includesPath, remapPath } from "$lib/utils/paths";
import type { PluginDocumentInfo } from "$lib/plugins/types";

export interface SessionLifecycleHooks {
  onFileOpen?: (doc: PluginDocumentInfo) => void | Promise<void>;
  onBeforeSave?: (doc: PluginDocumentInfo) => Promise<string>;
  onFileSave?: (doc: PluginDocumentInfo) => void | Promise<void>;
  onContentChange?: (doc: PluginDocumentInfo) => void;
}

export type SaveState = "idle" | "saving" | "saved" | "error";

/** A tab's content kind. "unsupported" is only assigned after a failed read
 *  (binary / non-UTF-8), never by classification alone. */
export type TabKind = FileKind;

/** Line ending style: the internal representation is always LF; `eol` is
 *  detected on read and restored on write so CRLF files survive a save. */
export type Eol = "lf" | "crlf";

/** Normalize a freshly-read file body to LF and detect its line ending. */
export function normalizeEol(raw: string): { content: string; eol: Eol } {
  const hasCrlf = raw.includes("\r\n");
  return {
    content: hasCrlf ? raw.replace(/\r\n/g, "\n") : raw,
    eol: hasCrlf ? "crlf" : "lf",
  };
}

/** Restore the original line ending before writing to disk. */
export function denormalizeEol(content: string, eol: Eol): string {
  return eol === "crlf" ? content.replace(/\n/g, "\r\n") : content;
}

/** Default debounce for autosave after the last keystroke (settings can
 *  override it via `autosaveMs`). */
const AUTOSAVE_MS = 1500;
/** Debounce for persisting the session to the store. */
const SESSION_SAVE_MS = 500;
/** Max closed tabs kept for Ctrl/Cmd+Shift+T (LIFO). */
export const CLOSED_TABS_LIMIT = 20;

const STORE_FILE = "app-store.json";
const SESSION_KEY = "session";

interface SessionData {
  tabs: string[];
  active: string | null;
}

export interface Tab {
  /** Unique per open instance (survives close/reopen of the same path). */
  id: number;
  path: string;
  name: string;
  /** Current content, LF-normalized (the editor is the source of truth
   *  while active). Markdown source for markdown tabs. */
  content: string;
  /** Content as last known on disk, LF-normalized (dirty comparison). */
  diskContent: string;
  meta: FileMeta | null;
  /** Cached ProseMirror doc for fast switching (null → re-parse Markdown).
   *  Markdown tabs only; text/unsupported tabs keep it null. */
  doc: PmNode | null;
  loading: boolean;
  error: string | null;
  /** markdown → TipTap, text → TextEditor, unsupported → placeholder.
   *  Optimistic at open time; downgraded to "unsupported" when the read
   *  fails with NotText/Encoding (binary / non-UTF-8). */
  kind: TabKind;
  /** Detected on read, restored on write (CRLF preservation). */
  eol: Eol;
  conflict: boolean;
  /** LF-normalized disk content captured when a conflict was detected. */
  diskContentAtConflict: string;
  saveState: SaveState;
  /** Bumped when content is refreshed under the editor (forces reload). */
  rev: number;
}

let nextTabId = 1;
let storeInstance: Store | null = null;

function baseName(path: string): string {
  return path.replace(/.*[\\/]/, "");
}

async function ensureStore(): Promise<Store | null> {
  if (storeInstance) return storeInstance;
  try {
    storeInstance = await Store.load(STORE_FILE, { autoSave: true });
  } catch (e) {
    console.error("session: store unavailable", e);
  }
  return storeInstance;
}

/** Build a fresh, loading tab for `path` (single-tab model factory). */
function makeTab(path: string): Tab {
  return {
    id: nextTabId++,
    path,
    name: baseName(path),
    content: "",
    diskContent: "",
    meta: null,
    doc: null,
    loading: true,
    error: null,
    kind: classifyFile(path),
    eol: "lf",
    conflict: false,
    diskContentAtConflict: "",
    saveState: "idle",
    rev: 0,
  };
}

function friendlyError(e: unknown, path: string): string {
  const err = e as { kind?: string; message?: string } | null;
  switch (err?.kind) {
    case "NotFound":
      return `File not found: ${path}`;
    case "NotText":
      return "This is not a text file.";
    case "Encoding":
      return "This file is not valid UTF-8 text.";
    case "PermissionDenied":
      return `Permission denied: ${path}`;
    default:
      return `Could not open file: ${path} (${String(e)})`;
  }
}

export class SessionStore {
  tabs = $state<Tab[]>([]);
  activePath = $state<string | null>(null);
  /** Recently closed tabs, LIFO (newest first), for Ctrl/Cmd+Shift+T. */
  closed = $state<Tab[]>([]);
  /** Autosave debounce (settings: `autosaveIntervalMs`). */
  autosaveMs = AUTOSAVE_MS;
  /** Optional lifecycle hook callbacks (wired to PluginRegistry). */
  hooks: SessionLifecycleHooks | null = null;

  private docInfo(tab: Tab): PluginDocumentInfo {
    return {
      path: tab.path,
      name: tab.name,
      kind: tab.kind,
      content: tab.content,
      dirty: this.isDirty(tab),
    };
  }

  private autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  private sessionTimer: ReturnType<typeof setTimeout> | null = null;

  get active(): Tab | null {
    return this.tabAt(this.activePath);
  }

  isDirty(tab: Tab): boolean {
    return tab.content !== tab.diskContent;
  }

  get activeDirty(): boolean {
    return this.active ? this.isDirty(this.active) : false;
  }

  /** Reactive lookup by path (returns the proxied tab). */
  tabAt(path: string | null): Tab | null {
    if (!path) return null;
    return this.tabs.find((t) => t.path === path) ?? null;
  }

  // --- opening / closing ------------------------------------------------

  /**
   * Single-tab model: opening a file REPLACES the currently open tab (there is
   * at most one tab). No-op when `path` is already the open tab. When the
   * current tab has unsaved changes and `force` is not set, the open is
   * deferred — the caller must confirm (save / discard) and retry with
   * `{ force: true }`.
   */
  async openFile(path: string, opts?: { force?: boolean }): Promise<void> {
    const cur = this.active;
    if (cur && cur.path === path) return; // already the single open tab
    if (cur && this.isDirty(cur) && !opts?.force) return; // confirm first
    this.cancelAutosave();
    // Always attempt the read: non-markdown files are plain text until the
    // backend proves otherwise (binary / non-UTF-8 → downgrade in loadTab).
    this.tabs = [makeTab(path)]; // single-tab: the array holds only this tab
    this.activePath = path;
    await this.loadTab(path);
    this.scheduleSessionSave();
  }

  /** Switch the active tab (caller commits the editor doc first). */
  activate(path: string): void {
    if (path === this.activePath || !this.tabAt(path)) return;
    this.cancelAutosave();
    this.activePath = path;
    this.scheduleSessionSave();
  }

  /**
   * Sync the live editor's ProseMirror doc into the active tab (the fast-switch
   * cache). Deliberately does NOT touch `content`: `applyUpdate` already keeps
   * `content` in sync on every real edit, and re-serializing here would write
   * the *canonical* Markdown form (which can differ textually from the original
   * file even when unedited) into `content`, falsely marking a clean tab dirty.
   */
  commitActiveDoc(doc: PmNode): void {
    const a = this.active;
    if (!a) return;
    a.doc = doc;
  }

  /** Close a tab. Returns "dirty" when the UI must confirm first. */
  closeTab(path: string): "dirty" | "closed" {
    const tab = this.tabAt(path);
    if (!tab) return "closed";
    if (this.isDirty(tab)) return "dirty";
    this.discardTab(path);
    return "closed";
  }

  /** Close a tab without confirmation. */
  discardTab(path: string): void {
    const tab = this.tabAt(path);
    this.cancelAutosave();
    this.tabs = this.tabs.filter((t) => t.path !== path);
    if (tab) this.pushClosed(tab);
    if (this.activePath === path) {
      this.activePath = this.tabs.length ? this.tabs[this.tabs.length - 1].path : null;
    }
    this.scheduleSessionSave();
  }

  /** Push a closed tab onto the LIFO stack (dedupe, trim to the limit). */
  private pushClosed(tab: Tab): void {
    // Drop the cached ProseMirror doc: reopenClosed always reloads from
    // disk, so keeping up to CLOSED_TABS_LIMIT full doc trees alive would
    // be pure memory waste.
    const entry: Tab = { ...tab, doc: null };
    this.closed = [entry, ...this.closed.filter((t) => t.path !== tab.path)].slice(
      0,
      CLOSED_TABS_LIMIT,
    );
  }

  /**
   * Reopen the most recently closed tab (LIFO). No-op (returns null) when the
   * stack is empty. Single-tab: if a *different* tab is currently open and
   * dirty, reopen is skipped (returns null) rather than silently discarding it.
   */
  async reopenClosed(): Promise<string | null> {
    const tab = this.closed[0];
    if (!tab) return null;
    const cur = this.active;
    if (cur && cur.path !== tab.path && this.isDirty(cur)) return null;
    this.closed = this.closed.slice(1);
    if (this.tabAt(tab.path)) {
      this.activePath = tab.path;
      this.scheduleSessionSave();
      return tab.path;
    }
    // Reopen fresh from disk (the file may have changed while closed).
    await this.openFile(tab.path);
    return tab.path;
  }

  /** Load a tab's content from disk. Resolves the tab from `this.tabs`
   *  (the reactive proxy) so every mutation below is reactive — callers must
   *  NOT pass a raw tab object (that would bypass $state and, e.g., leave
   *  `loading` stuck at true). */
  private async loadTab(path: string): Promise<void> {
    const tab = this.tabAt(path);
    if (!tab) return;
    tab.loading = true;
    try {
      const file = await readFile(path);
      const { content, eol } = normalizeEol(file.content);
      tab.content = content;
      tab.diskContent = content;
      tab.eol = eol;
      tab.meta = file.metadata;
      if (this.hooks?.onFileOpen) {
        void Promise.resolve(this.hooks.onFileOpen(this.docInfo(tab)));
      }
    } catch (e) {
      const err = e as { kind?: string } | null;
      if (err?.kind === "NotText" || err?.kind === "Encoding") {
        // Binary or non-UTF-8: not editable at all.
        tab.kind = "unsupported";
      } else {
        tab.error = friendlyError(e, path);
      }
    }
    tab.loading = false;
  }

  // --- content updates / autosave ---------------------------------------

  /** Editor content changed (active tab). */
  applyUpdate(markdown: string): void {
    const a = this.active;
    if (!a) return;
    a.content = markdown;
    if (a.saveState === "saved" || a.saveState === "error") a.saveState = "idle";
    this.hooks?.onContentChange?.(this.docInfo(a));
    this.scheduleAutosave();
  }

  /** Save the active tab. */
  async save(): Promise<boolean> {
    const a = this.active;
    if (!a) return false;
    if (!this.isDirty(a)) {
      a.saveState = "saved";
      return true;
    }
    this.cancelAutosave();
    a.saveState = "saving";
    try {
      if (this.hooks?.onBeforeSave) {
        const transformed = await this.hooks.onBeforeSave(this.docInfo(a));
        if (transformed !== a.content) {
          a.content = transformed;
        }
      }
      const meta = await writeFile(a.path, denormalizeEol(a.content, a.eol));
      a.diskContent = a.content;
      a.meta = meta;
      a.saveState = "saved";
      a.conflict = false;
      a.error = null;
      if (this.hooks?.onFileSave) {
        void Promise.resolve(this.hooks.onFileSave(this.docInfo(a)));
      }
      return true;
    } catch (e) {
      a.saveState = "error";
      a.error = `Save failed: ${String(e)}`;
      toasts.error(`Could not save ${a.name}`);
      return false;
    }
  }

  /** Save the active tab under a new path (re-keys the tab). */
  async saveAs(): Promise<boolean> {
    const a = this.active;
    if (!a) return false;
    const oldPath = a.path;
    const target = await dialogSave({ defaultPath: a.name });
    if (!target) return false;
    this.cancelAutosave();
    a.saveState = "saving";
    try {
      if (this.hooks?.onBeforeSave) {
        const transformed = await this.hooks.onBeforeSave(this.docInfo(a));
        if (transformed !== a.content) {
          a.content = transformed;
        }
      }
      const meta = await writeFile(target, denormalizeEol(a.content, a.eol));
      a.path = target;
      a.name = baseName(target);
      // The new extension may change the editor (e.g. Save As .md → .txt):
      // re-classify and drop the ProseMirror cache if the kind changed.
      const newKind = classifyFile(target);
      if (newKind !== a.kind) {
        a.kind = newKind;
        a.doc = null;
      }
      a.diskContent = a.content;
      a.meta = meta;
      a.saveState = "saved";
      a.conflict = false;
      a.error = null;
      if (this.activePath === oldPath) this.activePath = target;
      this.scheduleSessionSave();
      if (this.hooks?.onFileSave) {
        void Promise.resolve(this.hooks.onFileSave(this.docInfo(a)));
      }
      return true;
    } catch (e) {
      a.saveState = "error";
      a.error = `Save failed: ${String(e)}`;
      toasts.error(`Could not save ${baseName(target)}`);
      return false;
    }
  }

  /**
   * Re-key a path across all tab state after a successful rename on disk:
   * the open tab, the closed-tab stack, and `activePath` — for the renamed
   * node itself AND for any tab located underneath it (renaming a directory
   * moves all of its contents). Content and dirty state are untouched —
   * only the identity (path / name) moves. `activePath` re-keying re-runs
   * the page's `loadedKey` effect, which reloads the (unchanged) cached doc
   * under the new key. The debounced FS rename event that follows is a
   * no-op: it matches the tab on its NEW path and the on-disk content is
   * identical.
   */
  renamePath(oldPath: string, newPath: string): void {
    const rekey = (t: { path: string; name: string }): void => {
      const np = remapPath(t.path, oldPath, newPath);
      if (np !== t.path) {
        t.path = np;
        t.name = baseName(np);
      }
    };
    this.tabs.forEach(rekey);
    this.closed.forEach(rekey);
    this.activePath = remapPath(this.activePath ?? "", oldPath, newPath) || null;
    this.scheduleSessionSave();
  }

  /**
   * Drop closed-tab entries for a deleted path: the path itself and, for a
   * directory, everything recorded underneath it, so Ctrl/Cmd+Shift+T can
   * never reopen a deleted file. The closed stack is in-memory only.
   */
  dropClosedUnder(root: string): void {
    this.closed = this.closed.filter((t) => !includesPath(root, t.path));
  }

  // --- external changes / conflicts --------------------------------------

  /** React to debounced FS events for all open tabs. */
  async handleExternalChange(events: FsEvent[]): Promise<void> {
    for (const tab of this.tabs) {
      const ev = events.find(
        (e) =>
          e.path === tab.path ||
          e.path === tab.path + "/" ||
          (e.kind === "renamed" && e.oldPath === tab.path),
      );
      if (!ev) continue;

      if (ev.kind === "removed") {
        tab.error = "File was deleted externally.";
        continue;
      }

      if (ev.kind === "renamed") {
        // Distinguish the two rename directions:
        //  - renamed/moved FROM this path (`oldPath === tab.path`): the
        //    tab's file is gone → "moved externally" error.
        //  - renamed/moved TO this path (some other file landed here, or the
        //    app's own atomic save): the file still exists at `tab.path`,
        //    just with new content → fall through and handle it as a
        //    content change below (no false "moved externally").
        if (ev.oldPath === tab.path) {
          tab.error = "File was renamed or moved externally. Reopen it from the tree.";
          continue;
        }
        // Fall through to the read/compare logic.
      }

      let disk: FileContent;
      try {
        disk = await readFile(tab.path);
      } catch {
        tab.error = "File was deleted or is no longer readable.";
        continue;
      }
      // Normalize before comparing: tab.content is always LF, and the disk
      // copy may be CRLF (e.g. a Windows tool touched the file).
      const { content: diskContent, eol: diskEol } = normalizeEol(disk.content);
      if (diskContent === tab.content) continue; // our own save, ignore

      if (this.isDirty(tab)) {
        if (this.activePath === tab.path) this.cancelAutosave();
        tab.conflict = true;
        tab.diskContentAtConflict = diskContent;
        tab.eol = diskEol;
      } else {
        tab.content = diskContent;
        tab.diskContent = diskContent;
        tab.eol = diskEol;
        tab.meta = disk.metadata;
        tab.doc = null; // cached doc is stale
        tab.rev++; // force the editor to reload if this tab is active
      }
    }
  }

  /** Resolve a conflict on the active tab. */
  resolveConflict(keepMine: boolean): void {
    const a = this.active;
    if (!a || !a.conflict) return;
    this.cancelAutosave();
    a.conflict = false;
    if (keepMine) {
      void this.save();
    } else {
      a.content = a.diskContentAtConflict;
      a.diskContent = a.diskContentAtConflict;
      a.doc = null;
      a.saveState = "idle";
      a.rev++; // force the editor to reload the disk version
    }
  }

  // --- session persistence ------------------------------------------------

  /** Restore the last-open file (single-tab). Older entries from a
   *  multi-tab session are dropped; a missing file becomes an error tab. */
  async restoreSession(): Promise<void> {
    const s = await ensureStore();
    if (!s) return;
    const data = (await s.get<SessionData>(SESSION_KEY)) ?? null;
    if (!data || !Array.isArray(data.tabs) || data.tabs.length === 0) return;

    const path = data.active && data.tabs.includes(data.active) ? data.active : data.tabs[0];
    this.tabs = [makeTab(path)];
    this.activePath = path;
    await this.loadTab(path);
  }

  private scheduleSessionSave(): void {
    if (this.sessionTimer) clearTimeout(this.sessionTimer);
    this.sessionTimer = setTimeout(() => {
      this.sessionTimer = null;
      void this.persistSession();
    }, SESSION_SAVE_MS);
  }

  private async persistSession(): Promise<void> {
    const s = await ensureStore();
    if (!s) return;
    const data: SessionData = {
      tabs: this.tabs.map((t) => t.path),
      active: this.activePath,
    };
    await s.set(SESSION_KEY, data);
  }

  // --- autosave -----------------------------------------------------------

  private scheduleAutosave(): void {
    const a = this.active;
    if (!a || !this.isDirty(a)) return;
    this.cancelAutosave();
    this.autosaveTimer = setTimeout(() => {
      this.autosaveTimer = null;
      void this.save();
    }, this.autosaveMs);
  }

  private cancelAutosave(): void {
    if (this.autosaveTimer) {
      clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }
  }
}
