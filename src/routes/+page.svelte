<script lang="ts">
  import type { Editor } from "@tiptap/core";
  import { open as dialogOpen, save as dialogSave } from "@tauri-apps/plugin-dialog";
  import FileTree from "$lib/components/FileTree.svelte";
  import TreeToolbar from "$lib/components/TreeToolbar.svelte";
  import MarkdownEditor from "$lib/components/Editor/MarkdownEditor.svelte";
  import TextEditor from "$lib/components/Editor/TextEditor.svelte";
  import EditorToolbar from "$lib/components/Editor/EditorToolbar.svelte";
  import SearchBar from "$lib/components/Editor/SearchBar.svelte";
  import TabBar from "$lib/components/Editor/TabBar.svelte";
  import ConflictDialog from "$lib/components/Editor/ConflictDialog.svelte";
  import StatusBar from "$lib/components/Common/StatusBar.svelte";
  import ConfirmDialog from "$lib/components/Common/ConfirmDialog.svelte";
  import PromptDialog from "$lib/components/Common/PromptDialog.svelte";
  import ContextMenu from "$lib/components/Common/ContextMenu.svelte";
  import type { ContextMenuItem } from "$lib/components/Common/ContextMenu.svelte";
  import NewFileDialog from "$lib/components/Common/NewFileDialog.svelte";
  import NewFolderDialog from "$lib/components/Common/NewFolderDialog.svelte";
  import RenameDialog from "$lib/components/Common/RenameDialog.svelte";
  import { setActiveDocPathProvider } from "$lib/utils/mermaid-edit-window";
  import { openMermaidWindow } from "$lib/utils/mermaid-window";
  import { mermaidContextMenu } from "$lib/stores/mermaid-context-menu.svelte";
  import RecentFiles from "$lib/components/Common/RecentFiles.svelte";
  import Toasts from "$lib/components/Common/Toasts.svelte";
  import CommandPalette from "$lib/components/Common/CommandPalette.svelte";
  import type { PaletteCommand } from "$lib/components/Common/CommandPalette.svelte";
  import GlobalSearchBar from "$lib/components/Common/GlobalSearchBar.svelte";
  import SearchResults from "$lib/components/Common/SearchResults.svelte";
  import { SearchStore } from "$lib/stores/search.svelte";
  import SettingsPanel from "$lib/components/Settings/SettingsPanel.svelte";
  import { FileTreeStore, parentDir } from "$lib/stores/filetree.svelte";
  import { SessionStore } from "$lib/stores/session.svelte";
  import type { Tab } from "$lib/stores/session.svelte";
  import { RecentsStore } from "$lib/stores/recents.svelte";
  import { SettingsStore } from "$lib/stores/settings.svelte";
  import { toasts } from "$lib/stores/toast.svelte";
  import { pluginDialog } from "$lib/stores/plugin-dialog.svelte";
  import { PluginManager } from "$lib/plugins/manager.svelte";
  import { pluginRegistry } from "$lib/plugins/registry.svelte";
  import type { PluginEditorContextMenuContext } from "$lib/plugins/types";
  import { setMarkdown, setNodeContent } from "$lib/tiptap/serialize";
  import { insertClipboardImage, setImageBaseDir } from "$lib/tiptap/extensions/image-local";
  import {
    onFsChanged,
    checkForUpdates,
    createDir,
    createFile,
    deleteNode,
    fileExists,
    readFile,
    renameNode,
    writeFile,
    openConsole,
  } from "$lib/ipc/commands";
  import type { UpdateInfo } from "$lib/ipc/commands";
  import type { FsEvent, TreeNode } from "$lib/ipc/types";
  import { installUpdate } from "$lib/updates";
  import { TEXT_DIALOG_EXTENSIONS } from "$lib/utils/file-kind";
  import { findShortcut, type ShortcutDef } from "$lib/utils/shortcuts";
  import { getSearchState, setSearch } from "$lib/utils/search";
  import { docDirOf, hasExtension, includesPath, joinPath, isValidFileName } from "$lib/utils/paths";
  import { treeMenuItems } from "$lib/utils/tree-menu";
  import { printDocumentAsPdf } from "$lib/utils/pdf-export";

  const tree = new FileTreeStore();
  const session = new SessionStore();
  const recents = new RecentsStore();
  const settings = new SettingsStore();

  /** Live TipTap instance (null until the editor mounts). */
  let tipTap = $state<Editor | null>(null);

  const pluginManager = new PluginManager(settings, {
    getActiveDocument: () => {
      const a = session.active;
      if (!a || a.loading || a.error) return null;
      return {
        path: a.path,
        name: a.name,
        kind: a.kind,
        content: a.content,
        dirty: session.isDirty(a),
      };
    },
    getTipTap: () => tipTap,
    applyMarkdown: (md: string) => session.applyUpdate(md),
  });

  session.hooks = {
    onFileOpen: (doc) => pluginRegistry.emitFileOpen(doc),
    onBeforeSave: (doc) => pluginRegistry.runBeforeSave(doc),
    onFileSave: (doc) => pluginRegistry.emitFileSave(doc),
    onContentChange: (doc) => pluginRegistry.emitContentChange(doc),
  };
  /** Tab awaiting the dirty-close confirmation. */
  let pendingClosePath = $state<string | null>(null);
  /** New path awaiting the "replace current tab" confirmation (dirty). */
  let pendingReplacePath = $state<string | null>(null);
  /** Target path awaiting the "replace existing file" confirmation (Ctrl+N). */
  let pendingNewTarget = $state<string | null>(null);
  /** Tree context menu state (right-click on a row; null = closed). */
  let ctxMenu = $state<{ node: TreeNode; x: number; y: number } | null>(null);
  /** Editor context menu state (right-click inside editor when plugin items match). */
  let editorCtxMenu = $state<{
    x: number;
    y: number;
    ctx: PluginEditorContextMenuContext;
    items: ContextMenuItem[];
  } | null>(null);
  /** Folder the "New file" modal is creating in (null = closed). */
  let newFileDir = $state<string | null>(null);
  /** Folder the "New folder" modal is creating in (null = closed). */
  let newFolderDir = $state<string | null>(null);
  /** Tree node the "Rename" modal is renaming (null = closed). */
  let renameTarget = $state<TreeNode | null>(null);
  /** In-dialog error shown while the rename modal is open (null = none). */
  let renameError = $state<string | null>(null);
  /** Tree node awaiting delete confirmation (`dirty` = the open tab is the
   *  target or inside it and has unsaved changes). */
  let pendingDelete = $state<{ node: TreeNode; dirty: boolean } | null>(null);
  /** `${id}:${path}:${rev}` last loaded into the editor. */
  let loadedKey = $state<string | null>(null);
  /** Settings panel visibility. */
  let settingsOpen = $state(false);
  /** Command palette visibility (Ctrl/Cmd+P). */
  let paletteOpen = $state(false);
  /** Page-lifetime search store (the search bar is always visible; the
   *  results overlay shows iff the query is non-empty and the bar focused).
   *  Ctrl/Cmd+Shift+F focuses the bar via `requestFocus()`. */
  let searchStore = new SearchStore();
  $effect(() => {
    void searchStore.init();
    return () => searchStore.destroy();
  });
  /** Find/replace bar visibility (Ctrl/Cmd+F / +H). */
  let searchOpen = $state(false);
  let searchReplaceOpen = $state(false);
  /** Pending update announced by the (silent or manual) check. */
  let updateInfo = $state<UpdateInfo | null>(null);
  let updateChecking = $state(false);
  let updateError = $state<string | null>(null);

  /** Check the update endpoint. `notify` shows a toast on failure (used by
   *  the manual "Check now" in settings; the silent startup check passes
   *  false so an offline machine is not nagged at launch). */
  async function checkUpdates(notify = false): Promise<void> {
    if (updateChecking) return;
    updateChecking = true;
    updateError = null;
    try {
      updateInfo = await checkForUpdates();
    } catch (e) {
      updateError = String(e);
      updateInfo = null;
      if (notify) toasts.error("Update check failed");
    } finally {
      updateChecking = false;
    }
  }

  /** Download + install the pending update, then relaunch. */
  async function doInstallUpdate(): Promise<void> {
    try {
      await installUpdate();
    } catch (e) {
      updateError = String(e);
    }
  }

  $effect(() => {
    // Load roots and expand the user's home folder (default landing view).
    // Independent of each other: `openHome` synthesizes its own dir nodes and
    // keys state by path, so the tree renders once both are ready.
    void tree.loadRoots();
    void tree.openHome();
    void recents.load();
    void session.restoreSession();
    void settings.load().then(() => pluginManager.discoverAndLoad());
    // The edit window needs the live active-path for the save-time
    // re-validation — register it from here (the store is page-local).
    setActiveDocPathProvider(() => session.activePath);
    let disposed = false;
    let stops: Array<() => void> = [];
    void Promise.all([tree.startListening(), onFsChanged(handleFsEvent)]).then((fns) => {
      if (disposed) {
        fns.forEach((f) => f());
        return;
      }
      stops = fns;
    });
    return () => {
      disposed = true;
      setActiveDocPathProvider(null);
      stops.forEach((f) => f());
      void pluginManager.disposeAll();
      settings.destroy();
    };
  });

  // Once settings are loaded: apply editor/tree side effects.
  $effect(() => {
    if (!settings.loaded) return;
    session.autosaveMs = settings.autosaveIntervalMs;
    tree.showHidden = settings.showHiddenFiles;
  });

  // Silent startup update check (tracks only loaded + autoUpdate, so
  // unrelated setting changes never re-trigger it).
  let startupCheckDone = false;
  $effect(() => {
    const loaded = settings.loaded;
    const auto = settings.autoUpdate;
    if (!loaded) return;
    if (!auto) {
      startupCheckDone = false;
      return;
    }
    if (!startupCheckDone) {
      startupCheckDone = true;
      void checkUpdates();
    }
  });

  // Re-apply tree visibility when the hidden-files toggle changes.
  $effect(() => {
    if (!settings.loaded) return;
    if (tree.showHidden !== settings.showHiddenFiles) {
      tree.showHidden = settings.showHiddenFiles;
      void tree.refresh();
    }
  });

  // The tree's highlight follows the active document, no matter how it was
  // opened (tree row, recent files, welcome screen, dialog, startup restore);
  // closing the last tab clears it. This is the single source of truth for
  // `tree.selected`, so callers don't set it directly.
  $effect(() => {
    tree.selected = session.activePath;
  });

  /** Sync the live TipTap doc into the active tab (fast-switch cache). Only
   *  markdown tabs use the TipTap instance; text tabs keep their content in
   *  sync via `applyUpdate` on every keystroke. We do NOT re-serialize content
   *  here — that would write the canonical Markdown form into `content` and
   *  falsely mark an unedited tab dirty (see SessionStore.commitActiveDoc). */
  function commitActive(): void {
    const t = session.active;
    if (tipTap && t && t.kind === "markdown") {
      session.commitActiveDoc(tipTap.state.doc);
    }
  }

  /** Load a tab into the mounted editor (doc cache first, else Markdown). */
  function loadIntoEditor(tab: Tab): void {
    if (!tipTap) return;
    setImageBaseDir(docDirOf(tab.path));
    if (tab.doc) setNodeContent(tipTap, tab.doc);
    else setMarkdown(tipTap, tab.content);
  }

  // The search bar is bound to the active document; close it (and clear the
  // plugin's query) whenever the active tab changes (switch / close /
  // restore). Declared BEFORE the editor-reload effect below on purpose:
  // clearing the plugin state first means the reload does not decorate the
  // new tab's content with the old query for a frame. The `!== undefined`
  // read is how `activePath` is tracked under eslint's no-unused-expressions
  // (it is `string | null`, never actually undefined).
  $effect(() => {
    if (session.activePath !== undefined) {
      searchOpen = false;
      if (tipTap && !tipTap.isDestroyed && getSearchState(tipTap).opts.query) {
        setSearch(tipTap, { query: "" });
      }
    }
  });

  // Reload the editor when the active tab changes, finishes loading, or is
  // refreshed from disk (rev). Keyed by id:path:rev to avoid re-loading on
  // every keystroke.
  $effect(() => {
    const p = session.activePath;
    const ed = tipTap;
    if (!ed || !p) return;
    const t = session.tabAt(p);
    if (!t || t.loading || t.error || t.kind !== "markdown") return;
    const key = `${t.id}:${t.path}:${t.rev}`;
    if (loadedKey === key) return;
    loadedKey = key;
    loadIntoEditor(t);
  });

  function handleFsEvent(events: FsEvent[]): void {
    void session.handleExternalChange(events);
  }

  /**
   * Open from the recent-files list (sidebar panel or welcome screen): the
   * tree row was not clicked, so also reveal the file in the tree — expand
   * its folder chain, refresh the containing folder, and scroll the row
   * into view.
   */
  function onOpenRecent(path: string): void {
    void tree.revealInTree(path);
    void onOpenFile(path);
  }

  async function onOpenFile(path: string): Promise<void> {
    commitActive();
    const cur = session.active;
    if (cur && cur.path === path) return; // already the open tab
    // Single-tab: opening a different file replaces the current one. If the
    // current file has unsaved changes, confirm before discarding/replacing.
    if (cur && session.isDirty(cur)) {
      pendingReplacePath = path;
      return;
    }
    await session.openFile(path);
    void recents.add(path);
  }

  /** The user chose "Save and open" in the replace prompt. */
  async function confirmReplaceSaveAndOpen(): Promise<void> {
    const path = pendingReplacePath;
    pendingReplacePath = null;
    if (!path) return;
    commitActive();
    const ok = await session.save(); // save the current (dirty) tab
    if (!ok) return; // save failed → stay on the current file
    await session.openFile(path, { force: true });
    void recents.add(path);
  }

  /** The user chose "Discard and open" in the replace prompt. */
  async function confirmReplaceDiscardAndOpen(): Promise<void> {
    const path = pendingReplacePath;
    pendingReplacePath = null;
    if (!path) return;
    await session.openFile(path, { force: true }); // discards the current tab
    void recents.add(path);
  }

  function switchTo(path: string): void {
    if (path === session.activePath) return;
    commitActive();
    session.activate(path);
  }

  function requestClose(path: string): void {
    if (session.activePath === path) commitActive();
    const res = session.closeTab(path);
    if (res === "dirty") {
      pendingClosePath = path;
      return;
    }
    afterClose();
  }

  function afterClose(): void {
    pendingClosePath = null;
    if (!session.active) loadedKey = null;
  }

  async function confirmCloseSaveAndClose(): Promise<void> {
    const path = pendingClosePath;
    pendingClosePath = null;
    if (!path) return;
    commitActive();
    session.activePath = path;
    const ok = await session.save();
    if (ok) {
      session.discardTab(path);
      afterClose();
    }
  }

  function confirmCloseDiscard(): void {
    const path = pendingClosePath;
    pendingClosePath = null;
    if (!path) return;
    session.discardTab(path);
    afterClose();
  }

  async function doSave(): Promise<void> {
    commitActive();
    await session.save();
  }

  async function doSaveAs(): Promise<void> {
    commitActive();
    const ok = await session.saveAs();
    if (ok && session.active) {
      void recents.add(session.active.path);
      loadedKey = null; // path re-keyed; effect reloads the cached doc
    }
  }

  function canExportPdf(): boolean {
    const t = session.active;
    return !!t && !t.loading && !t.error && t.kind !== "unsupported";
  }

  function exportPdf(): void {
    const t = session.active;
    if (!t || !canExportPdf()) return;
    commitActive();
    printDocumentAsPdf(t.name);
  }

  function onKeepMine(): void {
    session.resolveConflict(true);
  }

  function onUseDisk(): void {
    session.resolveConflict(false);
  }

  async function openFileDialog(): Promise<void> {
    const res = await dialogOpen({
      multiple: false,
      filters: [
        { name: "Markdown", extensions: ["md", "markdown", "mdown", "mkd"] },
        { name: "Text", extensions: TEXT_DIALOG_EXTENSIONS },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (typeof res === "string") await onOpenFile(res);
  }

  // --- app shortcuts (registry; see $lib/utils/shortcuts) ----------------

  function nextTab(dir: 1 | -1): void {
    const paths = session.tabs.map((t) => t.path);
    if (paths.length < 2 || !session.activePath) return;
    const i = paths.indexOf(session.activePath);
    switchTo(paths[(i + dir + paths.length) % paths.length]);
  }

  function closeActiveTab(): void {
    if (session.activePath) requestClose(session.activePath);
  }

  async function reopenTab(): Promise<void> {
    const p = await session.reopenClosed();
    if (p) void recents.add(p);
  }

  /** Ctrl/Cmd+N: pick a path and create an empty text file there. */
  async function doNewFile(): Promise<void> {
    commitActive();
    const target = await dialogSave({
      defaultPath: "untitled.md",
      filters: [
        { name: "Markdown", extensions: ["md", "markdown", "mdown", "mkd"] },
        { name: "Text", extensions: TEXT_DIALOG_EXTENSIONS },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (!target) return;
    // Guard against silently truncating an existing file: the native save
    // dialog does not confirm overwrites on every platform.
    try {
      const existing = await readFile(target);
      if (existing.content.length > 0) {
        pendingNewTarget = target;
        return;
      }
    } catch {
      // No existing file (or unreadable) → proceed to create.
    }
    await createNewFile(target);
  }

  /** Write an empty file at `target` and open it. */
  async function createNewFile(target: string): Promise<void> {
    try {
      await writeFile(target, "");
    } catch (e) {
      console.error("New file failed:", e);
      toasts.error("Could not create the new file");
      return;
    }
    await onOpenFile(target);
    const name = target.split(/[\\/]/).pop() ?? target;
    toasts.success(`Created ${name}`);
  }

  /** The user confirmed the "replace existing file" prompt for Ctrl+N. */
  function onNewFileOverwrite(): void {
    const t = pendingNewTarget;
    pendingNewTarget = null;
    if (t) void createNewFile(t);
  }

  // --- tree context menu / new file in folder ----------------------------

  /** Right-click on a row: open the context menu at the cursor. */
  function onTreeContextMenu(e: CustomEvent<{ node: TreeNode; x: number; y: number }>): void {
    mermaidContextMenu.close(); // two menus never coexist
    ctxMenu = e.detail;
  }

  /** The diagram menu is the only other one: opening it closes the tree menu. */
  $effect(() => {
    if (mermaidContextMenu.state !== null) {
      ctxMenu = null;
      editorCtxMenu = null;
    }
  });

  function onEditorContextMenu(e: MouseEvent): void {
    const ed = tipTap;
    const a = session.active;
    const doc =
      a && !a.loading && !a.error
        ? {
            path: a.path,
            name: a.name,
            kind: a.kind,
            content: a.content,
            dirty: session.isDirty(a),
          }
        : null;
    const selection =
      ed && !ed.isDestroyed
        ? (() => {
            const { from, to } = ed.state.selection;
            return { from, to, text: ed.state.doc.textBetween(from, to, "\n") };
          })()
        : null;
    const ctx: PluginEditorContextMenuContext = { document: doc, selection };

    const pluginItems: ContextMenuItem[] = pluginRegistry.editorMenuItems
      .filter((item) => {
        try {
          return item.when ? item.when(ctx) : true;
        } catch {
          return false;
        }
      })
      .map((item) => ({ id: item.fullId, label: item.label }));

    // Leave the native browser menu intact when no plugin items apply.
    if (pluginItems.length === 0) return;

    e.preventDefault();
    ctxMenu = null;
    mermaidContextMenu.close();

    const items: ContextMenuItem[] = [];
    if (selection && selection.text.length > 0) {
      items.push({ id: "editor:copy", label: "Copy" });
    }
    items.push(...pluginItems);
    editorCtxMenu = { x: e.clientX, y: e.clientY, ctx, items };
  }

  function onEditorCtxMenuSelect(id: string): void {
    const menu = editorCtxMenu;
    editorCtxMenu = null;
    if (!menu) return;
    if (id === "editor:copy") {
      const text = menu.ctx.selection?.text ?? "";
      if (text) void navigator.clipboard?.writeText(text).catch(() => {});
      return;
    }
    const item = pluginRegistry.editorMenuItems.find((m) => m.fullId === id);
    if (item) {
      void Promise.resolve()
        .then(() => item.onClick(menu.ctx))
        .catch((err) => console.error(`[plugin:${item.pluginId}] editor menu error:`, err));
    }
  }

  /** "Show in new window" — the same read-only preview a left-click opens. */
  function onMermaidContextMenuSelect(): void {
    const menu = mermaidContextMenu.state;
    mermaidContextMenu.close(); // close first — then open, never twice
    if (!menu) return;
    void openMermaidWindow(menu.source);
  }

  /** Menu items depend on the right-clicked node: the core items come from
   *  `treeMenuItems` (see $lib/utils/tree-menu), plugin items are appended
   *  after them, filtered by their `when` guards. */
  const ctxMenuItems = $derived.by<ContextMenuItem[]>(() => {
    const node = ctxMenu?.node;
    if (!node) return [];
    const pluginItems: ContextMenuItem[] = pluginRegistry.fileTreeMenuItems
      .filter((item) => {
        try {
          return item.when ? item.when(node) : true;
        } catch {
          return false;
        }
      })
      .map((item) => ({ id: item.fullId, label: item.label }));
    return [...treeMenuItems(node), ...pluginItems];
  });

  /** Open a new terminal window with an interactive shell in the selected folder. */
  async function openConsoleInFolder(dir: string): Promise<void> {
    try {
      await openConsole(dir);
      toasts.success(`Console opened in ${dirDisplayName(dir)}`);
    } catch (e) {
      console.error("open_console failed", dir, e);
      const err = e as { message?: string } | null;
      toasts.error(
        err?.message ? `Could not open console — ${err.message}` : "Could not open console",
      );
    }
  }

  function onCtxMenuSelect(id: string): void {
    const menu = ctxMenu;
    ctxMenu = null; // the menu's own onClose follows immediately (idempotent)
    if (!menu) return;
    if (id === "new-file") newFileDir = menu.node.path;
    else if (id === "new-folder") newFolderDir = menu.node.path;
    else if (id === "open-console") void openConsoleInFolder(menu.node.path);
    else if (id === "rename") {
      renameTarget = menu.node;
      renameError = null;
    } else if (id === "delete") beginDelete(menu.node);
    else if (id.startsWith("plugin:")) {
      const item = pluginRegistry.fileTreeMenuItems.find((m) => m.fullId === id);
      if (item) {
        void Promise.resolve()
          .then(() => item.onClick(menu.node))
          .catch((e) => console.error(`[plugin:${item.pluginId}] menu item error:`, e));
      }
    }
  }

  /** Last path segment for display ("In <name>" in the modal). */
  function dirDisplayName(dir: string): string {
    return dir.replace(/.*[\\/]/, "") || dir;
  }

  /**
   * Create an empty file in `newFileDir` and open it. Appends ".md" when the
   * name has no extension. The backend refuses to overwrite an existing file
   * (`create_file` errors) — that becomes an error toast, never a silent
   * replacement.
   */
  async function createInDir(name: string): Promise<void> {
    const dir = newFileDir;
    newFileDir = null;
    if (!dir) return;
    const trimmed = name.trim();
    if (!isValidFileName(trimmed)) return; // the dialog blocks these already
    const finalName = hasExtension(trimmed) ? trimmed : trimmed + ".md";
    const path = joinPath(dir, finalName);
    try {
      await createFile(path);
    } catch (e) {
      console.error("create_file failed", path, e);
      toasts.error(`Could not create ${finalName}`);
      return;
    }
    toasts.success(`Created ${finalName}`);
    // Expand the folder if it was collapsed (its children may be unloaded or
    // stale) and refresh them so the new file is visible.
    void tree.ensureExpanded(dir);
    await onOpenFile(path);
  }

  /**
   * Create an empty folder in `newFolderDir`. The backend `create_dir` is
   * idempotent (`create_dir_all`), so an existing folder name is a no-op
   * success rather than an overwrite error — no confirmation needed.
   */
  async function createFolderInDir(name: string): Promise<void> {
    const dir = newFolderDir;
    newFolderDir = null;
    if (!dir) return;
    const trimmed = name.trim();
    if (!isValidFileName(trimmed)) return; // the dialog blocks these already
    const path = joinPath(dir, trimmed);
    try {
      await createDir(path);
    } catch (e) {
      console.error("create_dir failed", path, e);
      toasts.error(`Could not create ${trimmed}`);
      return;
    }
    toasts.success(`Created ${trimmed}`);
    // Expand the folder if it was collapsed (its children may be unloaded or
    // stale) and refresh them so the new folder is visible.
    void tree.ensureExpanded(dir);
  }

  /**
   * Rename `renameTarget` to `name` within its own folder. The backend
   * `rename_node` is a bare `std::fs::rename`, which on POSIX atomically
   * OVERWRITES an existing target — so the destination is pre-checked here
   * and a collision is reported in the dialog (which stays open) rather
   * than silently replacing another file.
   */
  async function onRenameSubmit(name: string): Promise<void> {
    const node = renameTarget;
    if (!node) return;
    const trimmed = name.trim();
    if (!isValidFileName(trimmed) || trimmed === node.name) return; // dialog blocks these
    const dir = parentDir(node.path);
    const newPath = joinPath(dir, trimmed);
    try {
      if (await fileExists(newPath)) {
        renameError = `“${trimmed}” already exists in this folder.`;
        return; // dialog stays open
      }
      await renameNode(node.path, newPath);
    } catch (e) {
      console.error("rename_node failed", node.path, newPath, e);
      renameError = "Rename failed (permission denied or the path is no longer valid).";
      return; // dialog stays open
    }
    renameTarget = null;
    renameError = null;
    toasts.success(`Renamed to ${trimmed}`);
    // Re-key every UI reference to the old path: the renamed node itself and
    // — for a folder rename — anything located underneath it (open/closed
    // tabs, recents). The debounced FS rename event that follows arrives
    // after this synchronous re-key, so it matches the tab on its NEW path
    // with identical content and is ignored.
    session.renamePath(node.path, newPath);
    void recents.renamePath(node.path, newPath);
    if (node.isDir) {
      // Carry the folder's cached tree state (expansion, children, watch) to
      // the new path instead of leaving it dangling under the old one.
      tree.moveDirState(node.path, newPath);
    }
    // Refresh the containing folder so the new name is visible even if the
    // debounced FS event is delayed (or the folder is not being watched).
    void tree.reloadDir(dir);
  }

  /** Right-click Delete: commit the editor, then pick the dialog the open
   *  tab's state requires. */
  function beginDelete(node: TreeNode): void {
    commitActive();
    const a = session.active;
    pendingDelete = {
      node,
      dirty: Boolean(a && includesPath(node.path, a.path) && session.isDirty(a)),
    };
  }

  function confirmDeletePlain(): void {
    const p = pendingDelete;
    pendingDelete = null;
    if (!p) return;
    void doDelete(p.node);
  }

  async function confirmDeleteSave(): Promise<void> {
    const p = pendingDelete;
    pendingDelete = null;
    if (!p) return;
    commitActive();
    if (!(await session.save())) return; // save() has already toasted; keep everything
    await doDelete(p.node);
  }

  function confirmDeleteDiscard(): void {
    const p = pendingDelete;
    pendingDelete = null;
    if (!p) return;
    void doDelete(p.node);
  }

  /** Delete on disk, then clean up every UI reference — in this order: the
   *  tab is discarded only after the delete succeeded, so a failed delete
   *  (permissions, vanished path) never closes anything. */
  async function doDelete(node: TreeNode): Promise<void> {
    try {
      await deleteNode(node.path);
    } catch (e) {
      console.error("delete_node failed", node.path, e);
      toasts.error(`Could not delete ${node.name}`);
      return;
    }
    const a = session.active;
    if (a && includesPath(node.path, a.path)) {
      session.discardTab(a.path);
      afterClose();
    }
    session.dropClosedUnder(node.path);
    if (node.isDir) {
      tree.removeDirState(node.path);
      void recents.removeUnder(node.path);
    } else {
      void recents.remove(node.path);
    }
    void tree.reloadDir(parentDir(node.path));
    toasts.success(`Deleted ${node.name}`);
  }

  function openSearch(withReplace: boolean): void {
    const t = session.active;
    if (!tipTap || !t || t.kind !== "markdown" || t.error) return;
    // Find/replace and the palette are mutually exclusive overlays. The
    // search results overlay needs no explicit close — opening either of
    // these steals focus from the search bar, which hides it.
    paletteOpen = false;
    searchReplaceOpen = withReplace;
    searchOpen = true;
  }

  const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

  const appShortcuts: ShortcutDef[] = [
    { id: "save", label: "Save", category: "File", keys: "Mod+S", run: () => void doSave() },
    {
      id: "saveAs",
      label: "Save As…",
      category: "File",
      keys: "Mod+Shift+S",
      run: () => void doSaveAs(),
    },
    {
      id: "exportPdf",
      label: "Export PDF…",
      category: "File",
      keys: "Mod+Shift+E",
      run: () => exportPdf(),
    },
    {
      id: "open",
      label: "Open File…",
      category: "File",
      keys: "Mod+O",
      run: () => void openFileDialog(),
    },
    { id: "new", label: "New File…", category: "File", keys: "Mod+N", run: () => void doNewFile() },
    { id: "closeTab", label: "Close Tab", category: "File", keys: "Mod+W", run: closeActiveTab },
    { id: "nextTab", label: "Next Tab", category: "File", keys: "Mod+Tab", run: () => nextTab(1) },
    {
      id: "prevTab",
      label: "Previous Tab",
      category: "File",
      keys: "Mod+Shift+Tab",
      run: () => nextTab(-1),
    },
    {
      id: "reopenTab",
      label: "Reopen Closed Tab",
      category: "File",
      keys: "Mod+Shift+T",
      run: () => void reopenTab(),
    },
    {
      id: "settings",
      label: "Settings",
      category: "General",
      keys: "Mod+,",
      run: () => (settingsOpen = true),
    },
    {
      id: "palette",
      label: "Command Palette",
      category: "General",
      keys: "Mod+P",
      run: () => (paletteOpen = !paletteOpen),
    },
    {
      id: "globalSearch",
      label: "Global Search",
      category: "Search",
      keys: "Mod+Shift+F",
      run: () => searchStore.requestFocus(),
    },
    { id: "find", label: "Find", category: "Editor", keys: "Mod+F", run: () => openSearch(false) },
    {
      id: "replace",
      label: "Find and Replace",
      category: "Editor",
      // macOS: Cmd+H is the system "Hide Application" (may be intercepted
      // and violates platform convention), so the primary binding there is
      // the macOS-standard Cmd+Alt+F; Cmd+H stays as a hidden secondary.
      // Elsewhere: Ctrl+H per spec.
      keys: isMac ? "Mod+Alt+F" : "Mod+H",
      run: () => openSearch(true),
    },
    {
      id: "insertClipboardImage",
      label: "Insert Image from Clipboard",
      category: "Editor",
      keys: "Mod+Shift+V",
      run: () => {
        if (tipTap && editorUsable()) void insertClipboardImage(tipTap);
      },
    },
    ...(isMac
      ? [
          {
            id: "replaceLegacy",
            label: "Find and Replace",
            category: "Editor",
            keys: "Mod+H",
            run: () => openSearch(true),
            hiddenFromPalette: true,
          },
        ]
      : []),
  ];

  // True while any overlay (settings / palette / find-replace / the dirty-close
  // confirm dialog) is open. Tab-level shortcuts are blocked behind a modal so
  // actions never fire "behind" it (e.g. Ctrl+W re-triggering close while the
  // confirm dialog is up, or Ctrl+S saving behind the settings panel).
  const overlayOpen = $derived(
    settingsOpen ||
      paletteOpen ||
      searchOpen ||
      pendingClosePath !== null ||
      pendingReplacePath !== null ||
      pendingDelete !== null ||
      newFileDir !== null ||
      newFolderDir !== null ||
      renameTarget !== null ||
      pluginDialog.active !== null,
  );

  function onKeydown(e: KeyboardEvent): void {
    const pluginShortcuts: ShortcutDef[] = pluginRegistry.commands
      .filter((c): c is typeof c & { keys: string } => typeof c.keys === "string" && c.keys.length > 0)
      .map((c) => ({
        id: c.fullId,
        label: c.label,
        category: c.category ?? "Plugins",
        keys: c.keys,
        run: () => {
          if (c.when && !c.when()) return;
          void Promise.resolve()
            .then(() => c.run())
            .catch((err) => {
              console.error(`[plugin:${c.pluginId}] command error:`, err);
              toasts.error(`Plugin command failed: ${c.label}`);
            });
        },
      }));
    const hit = findShortcut(e, [...appShortcuts, ...pluginShortcuts]);
    if (!hit) return;
    // Behind an open overlay, swallow every app shortcut — except Mod+P while
    // the palette is itself open (its toggle-close path). The overlays handle
    // their own Esc; tab-level keys must not act on the document underneath.
    if (overlayOpen && !(paletteOpen && hit.id === "palette")) return;
    // Consume: Tauri/OS default behavior (e.g. Cmd+W closing the window)
    // must not run — Ctrl/Cmd+W only ever closes a tab, never the window.
    e.preventDefault();
    e.stopPropagation();
    hit.run();
  }

  $effect(() => {
    window.addEventListener("keydown", onKeydown, true);
    return () => window.removeEventListener("keydown", onKeydown, true);
  });

  // --- command palette ----------------------------------------------------

  /** "Mod+Shift+S" → "Cmd+Shift+S" / "Ctrl+Shift+S" for display. */
  function formatKeys(spec: string): string {
    // On macOS, Cmd+Tab / Cmd+Shift+Tab are the OS application switcher and
    // never reach the webview; the working binding there is Ctrl+Tab (Mod
    // already matches Ctrl). Advertise Ctrl for Tab combos on every platform.
    // Token-replace "Mod" (word-boundary, global) so any modifier
    // combination formats correctly.
    const mod = spec.includes("Tab") ? "Ctrl" : isMac ? "Cmd" : "Ctrl";
    return spec.replace(/\bMod\b/g, mod);
  }

  function paletteDisabled(id: string): boolean {
    switch (id) {
      case "save":
      case "saveAs":
      case "closeTab":
        return !session.active;
      case "exportPdf":
        return !canExportPdf();
      case "nextTab":
      case "prevTab":
        return session.tabs.length < 2;
      case "reopenTab":
        return session.closed.length === 0;
      case "find":
      case "replace":
      case "insertClipboardImage":
        return !editorUsable();
      default:
        return false;
    }
  }

  // --- palette: editor formatting + theme --------------------------------

  /** An editable document is available for editor-level commands. */
  function editorUsable(): boolean {
    const t = session.active;
    return !!tipTap && !!t && t.kind === "markdown" && !t.error;
  }

  /** Task-item toggle (no stock TipTap command; mirrors the keymap). */
  function toggleTaskItem(): void {
    const ed = tipTap;
    if (!ed) return;
    const from = ed.state.selection.$from;
    let inTaskItem = false;
    for (let d = 0; d < from.depth; d++) {
      if (from.node(d + 1).type.name === "taskItem") inTaskItem = true;
    }
    if (inTaskItem) ed.chain().focus().liftListItem("taskItem").run();
    else ed.chain().focus().wrapIn("taskList").run();
  }

  /** Prompt-based link, same semantics as the toolbar / Mod-k. */
  function paletteSetLink(): void {
    const ed = tipTap;
    if (!ed) return;
    const url = window.prompt("Link URL", "https://");
    if (url === null) return;
    const chain = ed.chain().focus().extendMarkRange("link");
    if (ed.isActive("link") && url === "https://") chain.unsetLink().run();
    else chain.setLink({ href: url }).run();
  }

  /** Switch between the two concrete themes (system mode resolves first). */
  function toggleTheme(): void {
    settings.setTheme(settings.effectiveTheme === "dark" ? "light" : "dark");
  }

  /** Editor-formatting commands (palette-only; keys shown as hints). */
  const editorPaletteCommands = $derived.by<PaletteCommand[]>(() => {
    const usable = editorUsable();
    const ed = tipTap;
    const fmt = (id: string, label: string, keys: string | undefined, run: () => void) => ({
      id,
      label,
      category: "Format",
      keys,
      run,
      disabled: !usable,
    });
    return [
      fmt("fmt-bold", "Bold", "Mod+B", () => ed?.chain().focus().toggleBold().run()),
      fmt("fmt-italic", "Italic", "Mod+I", () => ed?.chain().focus().toggleItalic().run()),
      // Mod+Shift+S is reserved for "Save As" (app-level), so no key hint.
      fmt("fmt-strike", "Strikethrough", undefined, () => ed?.chain().focus().toggleStrike().run()),
      fmt("fmt-code", "Inline Code", "Mod+E", () => ed?.chain().focus().toggleCode().run()),
      fmt("fmt-h1", "Heading 1", "Mod+Shift+1", () =>
        ed?.chain().focus().toggleHeading({ level: 1 }).run(),
      ),
      fmt("fmt-h2", "Heading 2", "Mod+Shift+2", () =>
        ed?.chain().focus().toggleHeading({ level: 2 }).run(),
      ),
      fmt("fmt-h3", "Heading 3", "Mod+Shift+3", () =>
        ed?.chain().focus().toggleHeading({ level: 3 }).run(),
      ),
      fmt("fmt-h4", "Heading 4", "Mod+Shift+4", () =>
        ed?.chain().focus().toggleHeading({ level: 4 }).run(),
      ),
      fmt("fmt-h5", "Heading 5", "Mod+Shift+5", () =>
        ed?.chain().focus().toggleHeading({ level: 5 }).run(),
      ),
      fmt("fmt-h6", "Heading 6", "Mod+Shift+6", () =>
        ed?.chain().focus().toggleHeading({ level: 6 }).run(),
      ),
      fmt("fmt-bullet", "Bullet List", "Mod+Shift+8", () =>
        ed?.chain().focus().toggleBulletList().run(),
      ),
      fmt("fmt-ordered", "Ordered List", "Mod+Shift+7", () =>
        ed?.chain().focus().toggleOrderedList().run(),
      ),
      fmt("fmt-quote", "Blockquote", "Mod+Shift+Q", () =>
        ed?.chain().focus().toggleBlockquote().run(),
      ),
      fmt("fmt-codeblock", "Code Block", "Mod+Shift+C", () =>
        ed?.chain().focus().toggleCodeBlock().run(),
      ),
      fmt("fmt-task", "Task Item", "Mod+Shift+X", () => toggleTaskItem()),
      fmt("fmt-link", "Insert Link…", "Mod+K", () => paletteSetLink()),
    ];
  });

  /** Theme toggle command; the label shows the theme it will switch TO. */
  const themeCommand = $derived<PaletteCommand>({
    id: "theme",
    label: settings.effectiveTheme === "dark" ? "Theme: Light" : "Theme: Dark",
    category: "View",
    run: toggleTheme,
    disabled: false,
  });

  const paletteCommands = $derived.by<PaletteCommand[]>(() => {
    const fromApp = appShortcuts
      .filter((s) => !s.hiddenFromPalette)
      .map((s) => ({
        id: s.id,
        label: s.label,
        category: s.category,
        keys: formatKeys(s.keys),
        run: s.run,
        disabled: paletteDisabled(s.id),
      }));
    const fromEditor = editorPaletteCommands.map((c) => ({
      ...c,
      keys: c.keys ? formatKeys(c.keys) : undefined,
    }));
    const fromPlugins: PaletteCommand[] = pluginRegistry.commands.map((c) => {
      let disabled = false;
      try {
        disabled = c.when ? !c.when() : false;
      } catch {
        disabled = true;
      }
      return {
        id: c.fullId,
        label: c.label,
        category: c.category ?? "Plugins",
        keys: c.keys ? formatKeys(c.keys) : undefined,
        disabled,
        run: () => {
          void Promise.resolve()
            .then(() => c.run())
            .catch((err) => {
              console.error(`[plugin:${c.pluginId}] command error:`, err);
              toasts.error(`Plugin command failed: ${c.label}`);
            });
        },
      };
    });
    return [...fromApp, ...fromEditor, themeCommand, ...fromPlugins];
  });

  const pendingCloseTab = $derived(pendingClosePath ? session.tabAt(pendingClosePath) : null);
  /** The tab being replaced (shown in the replace confirmation dialog). */
  const pendingReplaceCurrent = $derived(pendingReplacePath !== null ? session.active : null);
</script>

<div class="app">
  <aside class="sidebar">
    <TreeToolbar store={tree} activePath={session.activePath} />
    <FileTree
      store={tree}
      on:openfile={(e) => void onOpenFile(e.detail)}
      on:treecontextmenu={(e) => onTreeContextMenu(e)}
    />
    <!-- Recent files: 1/4 of the sidebar (the tree above takes the 3/4).
         Hidden entirely while the list is empty. -->
    <RecentFiles
      entries={recents.entries}
      onOpen={onOpenRecent}
      onRemove={(p) => void recents.remove(p)}
    />
  </aside>

  <main class="editor-pane">
    <GlobalSearchBar store={searchStore} {onOpenFile} />

    {#if updateInfo}
      <div class="update-banner">
        <span>Nibwell {updateInfo.version} is available.</span>
        <span class="actions">
          <button class="primary" onclick={() => void doInstallUpdate()}>Restart to update</button>
          <button onclick={() => (updateInfo = null)}>Later</button>
        </span>
      </div>
    {/if}

    {#if session.tabs.length === 0}
      <div class="welcome">
        <h1>Nibwell</h1>
        <p class="muted">Select a file in the tree, or press Ctrl+O.</p>
        <RecentFiles
          entries={recents.entries}
          onOpen={onOpenRecent}
          onRemove={(p) => void recents.remove(p)}
        />
      </div>
    {:else}
      <TabBar
        tabs={session.tabs}
        activePath={session.activePath}
        onSwitch={switchTo}
        onClose={requestClose}
        onAdd={() => void openFileDialog()}
        onSettings={() => (settingsOpen = true)}
      />

      {#if !session.active}
        <div class="placeholder muted">No document open.</div>
      {:else}
        {@const tab = session.active}
        {#if tab.kind === "unsupported"}
          <div class="placeholder muted">Preview not available for this file type.</div>
        {:else if tab.error}
          <div class="error-banner">⚠ {tab.error}</div>
        {:else if tab.loading}
          <div class="placeholder muted">Loading…</div>
        {:else if tab.kind === "text"}
          <div class="text-editor-host">
            <TextEditor
              content={tab.content}
              tabSize={settings.tabSize}
              onUpdate={(text) => session.applyUpdate(text)}
            />
          </div>
          <pre class="print-text-document">{tab.content}</pre>
          <StatusBar
            content={tab.content}
            saveState={tab.saveState}
            dirty={tab.content !== tab.diskContent}
            conflict={tab.conflict}
            metaSize={tab.meta?.size ?? null}
          />
        {:else}
          <EditorToolbar
            editor={tipTap}
            enableMath={settings.enableMath}
            enableFootnotes={settings.enableFootnotes}
            pluginButtons={pluginRegistry.toolbarButtons}
            onExportPdf={exportPdf}
          />
          {#if searchOpen && tipTap}
            <SearchBar
              editor={tipTap}
              replace={searchReplaceOpen}
              on:close={() => (searchOpen = false)}
            />
          {/if}
          <MarkdownEditor
            bind:editor={tipTap}
            content={tab.content}
            onUpdate={(md) => session.applyUpdate(md)}
            extraExtensions={pluginRegistry.allTipTapExtensions}
            schemaVersion={pluginRegistry.editorSchemaVersion}
            onContextMenu={onEditorContextMenu}
          />
          <StatusBar
            content={tab.content}
            saveState={tab.saveState}
            dirty={tab.content !== tab.diskContent}
            conflict={tab.conflict}
            metaSize={tab.meta?.size ?? null}
          />
        {/if}
      {/if}
    {/if}

    {#if session.active?.conflict && session.activePath}
      <ConflictDialog path={session.activePath} {onKeepMine} {onUseDisk} />
    {/if}

    {#if pendingCloseTab}
      <ConfirmDialog
        title="Unsaved changes"
        message="“{pendingCloseTab.name}” has unsaved changes. Save them before closing?"
        confirmLabel="Save and close"
        secondaryLabel="Discard"
        cancelLabel="Cancel"
        onConfirm={() => void confirmCloseSaveAndClose()}
        onSecondary={confirmCloseDiscard}
        onCancel={() => (pendingClosePath = null)}
      />
    {/if}

    {#if pendingDelete && !pendingDelete.dirty}
      <ConfirmDialog
        title="Delete"
        message={pendingDelete.node.isDir
          ? `Delete “${pendingDelete.node.name}” and everything inside it? This cannot be undone.`
          : `Delete “${pendingDelete.node.name}”? This cannot be undone.`}
        confirmLabel="Delete"
        cancelLabel="Cancel"
        onConfirm={confirmDeletePlain}
        onCancel={() => (pendingDelete = null)}
      />
    {/if}
    {#if pendingDelete && pendingDelete.dirty}
      <ConfirmDialog
        title="Unsaved changes"
        message={pendingDelete.node.isDir
          ? `“${pendingDelete.node.name}” contains an open file with unsaved changes. Save before deleting?`
          : `“${pendingDelete.node.name}” is open with unsaved changes. Save before deleting?`}
        confirmLabel="Save and delete"
        secondaryLabel="Delete"
        cancelLabel="Cancel"
        onConfirm={() => void confirmDeleteSave()}
        onSecondary={confirmDeleteDiscard}
        onCancel={() => (pendingDelete = null)}
      />
    {/if}

    {#if pendingReplacePath && pendingReplaceCurrent}
      <ConfirmDialog
        title="Unsaved changes"
        message="“{pendingReplaceCurrent.name}” has unsaved changes. Save them before opening “{pendingReplacePath.replace(
          /.*[\\/]/,
          '',
        )}”?"
        confirmLabel="Save and open"
        secondaryLabel="Discard and open"
        cancelLabel="Cancel"
        onConfirm={() => void confirmReplaceSaveAndOpen()}
        onSecondary={() => void confirmReplaceDiscardAndOpen()}
        onCancel={() => (pendingReplacePath = null)}
      />
    {/if}

    {#if pendingNewTarget}
      <ConfirmDialog
        title="Replace file?"
        message="“{pendingNewTarget
          .split(/[\\/]/)
          .pop()}” already exists and is not empty. Replace it?"
        confirmLabel="Replace"
        cancelLabel="Cancel"
        onConfirm={onNewFileOverwrite}
        onCancel={() => (pendingNewTarget = null)}
      />
    {/if}

    {#if ctxMenu}
      <ContextMenu
        x={ctxMenu.x}
        y={ctxMenu.y}
        items={ctxMenuItems}
        onSelect={onCtxMenuSelect}
        onClose={() => (ctxMenu = null)}
      />
    {/if}

    {#if editorCtxMenu}
      <ContextMenu
        x={editorCtxMenu.x}
        y={editorCtxMenu.y}
        items={editorCtxMenu.items}
        onSelect={onEditorCtxMenuSelect}
        onClose={() => (editorCtxMenu = null)}
      />
    {/if}

    {#if mermaidContextMenu.state}
      {@const menu = mermaidContextMenu.state}
      <ContextMenu
        x={menu.x}
        y={menu.y}
        items={[{ id: "show-in-new-window", label: "Show in new window" }]}
        onSelect={onMermaidContextMenuSelect}
        onClose={() => mermaidContextMenu.close()}
      />
    {/if}

    {#if newFileDir}
      <NewFileDialog
        dirLabel={dirDisplayName(newFileDir)}
        onCreate={(name) => void createInDir(name)}
        onCancel={() => (newFileDir = null)}
      />
    {/if}

    {#if newFolderDir}
      <NewFolderDialog
        dirLabel={dirDisplayName(newFolderDir)}
        onCreate={(name) => void createFolderInDir(name)}
        onCancel={() => (newFolderDir = null)}
      />
    {/if}

    {#if renameTarget}
      <RenameDialog
        oldName={renameTarget.name}
        dirLabel={dirDisplayName(parentDir(renameTarget.path))}
        error={renameError}
        onEdit={() => (renameError = null)}
        onRename={(name) => void onRenameSubmit(name)}
        onCancel={() => {
          renameTarget = null;
          renameError = null;
        }}
      />
    {/if}

    {#if settingsOpen}
      <SettingsPanel
        {settings}
        {pluginManager}
        {updateInfo}
        {updateChecking}
        {updateError}
        onCheckNow={() => void checkUpdates(true)}
        onInstall={() => void doInstallUpdate()}
        onClose={() => (settingsOpen = false)}
      />
    {/if}

    {#if pluginDialog.active?.kind === "prompt"}
      {@const dlg = pluginDialog.active.options}
      <PromptDialog
        title={dlg.title}
        message={dlg.message}
        placeholder={dlg.placeholder}
        defaultValue={dlg.defaultValue}
        multiline={dlg.multiline}
        confirmLabel={dlg.confirmLabel}
        cancelLabel={dlg.cancelLabel}
        onSubmit={(v) => pluginDialog.submitPrompt(v)}
        onCancel={() => pluginDialog.cancelActive()}
      />
    {:else if pluginDialog.active?.kind === "confirm"}
      {@const dlg = pluginDialog.active.options}
      <ConfirmDialog
        title={dlg.title}
        message={dlg.message}
        confirmLabel={dlg.confirmLabel ?? "OK"}
        cancelLabel={dlg.cancelLabel ?? "Cancel"}
        onConfirm={() => pluginDialog.resolveConfirm(true)}
        onCancel={() => pluginDialog.resolveConfirm(false)}
      />
    {/if}

    {#if paletteOpen}
      <div
        class="palette-backdrop"
        role="presentation"
        onclick={(e) => {
          // Close only on a click on the dimmed area itself (not the panel).
          if (e.target === e.currentTarget) paletteOpen = false;
        }}
      >
        <CommandPalette
          commands={paletteCommands}
          on:close={() => {
            paletteOpen = false;
            // Return focus to the editor (keyboard users must not land on
            // <body> when the palette closes).
            if (tipTap && !tipTap.isDestroyed) tipTap.commands.focus();
          }}
        />
      </div>
    {/if}

    {#if searchStore.overlayVisible}
      <SearchResults store={searchStore} {onOpenFile} />
    {/if}
  </main>

  <Toasts />
</div>

<style>
  .app {
    display: flex;
    height: 100vh;
    overflow: hidden;
  }

  .sidebar {
    width: 280px;
    min-width: 200px;
    display: flex;
    flex-direction: column;
    border-right: 1px solid var(--border);
    background: var(--bg-panel);
  }

  /* Separator between the file tree and the recent-files panel below it. */
  .sidebar :global(.recents) {
    border-top: 1px solid var(--border);
  }

  .editor-pane {
    --search-bar-h: 41px;
    flex: 1;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    position: relative;
  }

  .text-editor-host {
    display: flex;
    flex: 1;
    min-height: 0;
    flex-direction: column;
  }

  .placeholder {
    margin: auto;
    padding: 1.5rem 2rem;
  }

  .welcome {
    margin: auto;
    text-align: center;
    width: 100%;
    max-width: 480px;
  }

  .welcome h1 {
    margin: 0 0 0.4rem;
  }

  .welcome .muted {
    opacity: 0.55;
    font-size: 0.9rem;
    margin-bottom: 1.5rem;
  }

  .welcome :global(.recents) {
    text-align: left;
  }

  .error-banner {
    margin: 12px 14px;
    padding: 10px 14px;
    border-radius: 8px;
    background: rgba(220, 38, 38, 0.14);
    color: var(--error);
    font-size: 0.88rem;
  }

  .update-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin: 10px 14px 0;
    padding: 9px 14px;
    border-radius: 8px;
    background: rgba(37, 99, 235, 0.14);
    color: var(--text);
    font-size: 0.85rem;
  }

  .update-banner .actions {
    display: flex;
    gap: 8px;
  }

  .update-banner button {
    border: 1px solid var(--border);
    background: transparent;
    color: inherit;
    padding: 5px 12px;
    border-radius: 7px;
    cursor: pointer;
    font-size: 0.8rem;
  }

  .update-banner button.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }

  .palette-backdrop {
    /* fixed (not absolute): must cover the sidebar too — the palette is
       aria-modal="true", so nothing outside it may stay interactive. */
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.25);
    z-index: 40;
  }

  :root {
    font-family: Inter, Avenir, Helvetica, Arial, sans-serif;
    font-size: 16px;
    color: var(--text);
    background-color: var(--bg);
    -webkit-font-smoothing: antialiased;
  }
</style>
