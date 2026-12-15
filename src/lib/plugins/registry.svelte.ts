import type { AnyExtension } from "@tiptap/core";
import type {
  Disposable,
  PluginBeforeSaveHook,
  PluginCommandDef,
  PluginContentChangeHook,
  PluginDocumentInfo,
  PluginEditorMenuItemDef,
  PluginFenceBlockDef,
  PluginFileOpenHook,
  PluginFileSaveHook,
  PluginFileTreeMenuItemDef,
  PluginToolbarButtonDef,
} from "./types";
import { createPluginFenceExtension } from "./fence-extension";

export interface RegisteredPluginCommand extends PluginCommandDef {
  pluginId: string;
  fullId: string;
}

export interface RegisteredToolbarButton extends PluginToolbarButtonDef {
  pluginId: string;
  fullId: string;
}

export interface RegisteredFileTreeMenuItem extends PluginFileTreeMenuItemDef {
  pluginId: string;
  fullId: string;
}

export interface RegisteredEditorMenuItem extends PluginEditorMenuItemDef {
  pluginId: string;
  fullId: string;
}

export interface RegisteredFenceBlock extends PluginFenceBlockDef {
  regId: number;
  pluginId: string;
  normalizedLang: string;
  extension: AnyExtension;
}

export interface RegisteredTipTapExtension {
  regId: number;
  pluginId: string;
  extension: AnyExtension;
}

interface RegisteredHook<T> {
  pluginId: string;
  fn: T;
}

/**
 * Reactive registry of all live contributions from active plugins.
 * UI components (EditorToolbar, CommandPalette, FileTree context menu,
 * MarkdownEditor, ReadOnlyViewer) subscribe directly to these runes.
 */
export class PluginRegistry {
  commands = $state<RegisteredPluginCommand[]>([]);
  toolbarButtons = $state<RegisteredToolbarButton[]>([]);
  fileTreeMenuItems = $state<RegisteredFileTreeMenuItem[]>([]);
  editorMenuItems = $state<RegisteredEditorMenuItem[]>([]);
  fenceBlocks = $state<RegisteredFenceBlock[]>([]);
  tiptapExtensions = $state<RegisteredTipTapExtension[]>([]);
  /** Bumped whenever TipTap extensions or fence blocks change so MarkdownEditor recreates cleanly. */
  editorSchemaVersion = $state(0);
  private nextRegId = 1;

  private fileOpenHooks: RegisteredHook<PluginFileOpenHook>[] = [];
  private beforeSaveHooks: RegisteredHook<PluginBeforeSaveHook>[] = [];
  private fileSaveHooks: RegisteredHook<PluginFileSaveHook>[] = [];
  private contentChangeHooks: RegisteredHook<PluginContentChangeHook>[] = [];

  get allTipTapExtensions(): AnyExtension[] {
    return [
      ...this.fenceBlocks.map((b) => b.extension),
      ...this.tiptapExtensions.map((e) => e.extension),
    ];
  }

  getFenceBlock(language: string): RegisteredFenceBlock | null {
    const norm = language.trim().toLowerCase();
    if (!norm) return null;
    return this.fenceBlocks.find((b) => b.normalizedLang === norm) ?? null;
  }

  registerCommand(pluginId: string, def: PluginCommandDef): Disposable {
    const fullId = `plugin:${pluginId}:${def.id}`;
    const entry: RegisteredPluginCommand = { ...def, pluginId, fullId };
    this.commands = [...this.commands.filter((c) => c.fullId !== fullId), entry];
    return {
      dispose: () => {
        this.commands = this.commands.filter((c) => c.fullId !== fullId);
      },
    };
  }

  registerToolbarButton(pluginId: string, def: PluginToolbarButtonDef): Disposable {
    const fullId = `plugin:${pluginId}:${def.id}`;
    const entry: RegisteredToolbarButton = { ...def, pluginId, fullId };
    this.toolbarButtons = [...this.toolbarButtons.filter((b) => b.fullId !== fullId), entry];
    return {
      dispose: () => {
        this.toolbarButtons = this.toolbarButtons.filter((b) => b.fullId !== fullId);
      },
    };
  }

  registerFileTreeMenuItem(pluginId: string, def: PluginFileTreeMenuItemDef): Disposable {
    const fullId = `plugin:${pluginId}:${def.id}`;
    const entry: RegisteredFileTreeMenuItem = { ...def, pluginId, fullId };
    this.fileTreeMenuItems = [
      ...this.fileTreeMenuItems.filter((m) => m.fullId !== fullId),
      entry,
    ];
    return {
      dispose: () => {
        this.fileTreeMenuItems = this.fileTreeMenuItems.filter((m) => m.fullId !== fullId);
      },
    };
  }

  registerEditorMenuItem(pluginId: string, def: PluginEditorMenuItemDef): Disposable {
    const fullId = `plugin:${pluginId}:${def.id}`;
    const entry: RegisteredEditorMenuItem = { ...def, pluginId, fullId };
    this.editorMenuItems = [...this.editorMenuItems.filter((m) => m.fullId !== fullId), entry];
    return {
      dispose: () => {
        this.editorMenuItems = this.editorMenuItems.filter((m) => m.fullId !== fullId);
      },
    };
  }

  registerExtension(pluginId: string, extension: AnyExtension): Disposable {
    const regId = this.nextRegId++;
    const entry: RegisteredTipTapExtension = { regId, pluginId, extension };
    this.tiptapExtensions = [...this.tiptapExtensions, entry];
    this.editorSchemaVersion++;
    return {
      dispose: () => {
        const before = this.tiptapExtensions.length;
        this.tiptapExtensions = this.tiptapExtensions.filter((e) => e.regId !== regId);
        if (this.tiptapExtensions.length !== before) this.editorSchemaVersion++;
      },
    };
  }

  registerFenceBlock(pluginId: string, def: PluginFenceBlockDef): Disposable {
    const regId = this.nextRegId++;
    const normalizedLang = def.language.trim().toLowerCase();
    const extension = createPluginFenceExtension(pluginId, normalizedLang, def.render);
    const entry: RegisteredFenceBlock = { regId, ...def, pluginId, normalizedLang, extension };
    this.fenceBlocks = [
      ...this.fenceBlocks.filter((b) => b.normalizedLang !== normalizedLang),
      entry,
    ];
    this.editorSchemaVersion++;
    return {
      dispose: () => {
        const before = this.fenceBlocks.length;
        this.fenceBlocks = this.fenceBlocks.filter((b) => b.regId !== regId);
        if (this.fenceBlocks.length !== before) this.editorSchemaVersion++;
      },
    };
  }

  registerFileOpenHook(pluginId: string, fn: PluginFileOpenHook): Disposable {
    const entry = { pluginId, fn };
    this.fileOpenHooks.push(entry);
    return {
      dispose: () => {
        this.fileOpenHooks = this.fileOpenHooks.filter((h) => h !== entry);
      },
    };
  }

  registerBeforeSaveHook(pluginId: string, fn: PluginBeforeSaveHook): Disposable {
    const entry = { pluginId, fn };
    this.beforeSaveHooks.push(entry);
    return {
      dispose: () => {
        this.beforeSaveHooks = this.beforeSaveHooks.filter((h) => h !== entry);
      },
    };
  }

  registerFileSaveHook(pluginId: string, fn: PluginFileSaveHook): Disposable {
    const entry = { pluginId, fn };
    this.fileSaveHooks.push(entry);
    return {
      dispose: () => {
        this.fileSaveHooks = this.fileSaveHooks.filter((h) => h !== entry);
      },
    };
  }

  registerContentChangeHook(pluginId: string, fn: PluginContentChangeHook): Disposable {
    const entry = { pluginId, fn };
    this.contentChangeHooks.push(entry);
    return {
      dispose: () => {
        this.contentChangeHooks = this.contentChangeHooks.filter((h) => h !== entry);
      },
    };
  }

  // --- hook dispatchers (isolated per plugin) ------------------------------

  async emitFileOpen(doc: PluginDocumentInfo): Promise<void> {
    for (const h of [...this.fileOpenHooks]) {
      try {
        await h.fn(doc);
      } catch (e) {
        console.error(`[plugin:${h.pluginId}] onFileOpen error:`, e);
      }
    }
  }

  async runBeforeSave(doc: PluginDocumentInfo): Promise<string> {
    let current = doc.content;
    for (const h of [...this.beforeSaveHooks]) {
      try {
        const next = await h.fn({ ...doc, content: current });
        if (typeof next === "string") {
          current = next;
        }
      } catch (e) {
        console.error(`[plugin:${h.pluginId}] onBeforeSave error:`, e);
      }
    }
    return current;
  }

  async emitFileSave(doc: PluginDocumentInfo): Promise<void> {
    for (const h of [...this.fileSaveHooks]) {
      try {
        await h.fn(doc);
      } catch (e) {
        console.error(`[plugin:${h.pluginId}] onFileSave error:`, e);
      }
    }
  }

  emitContentChange(doc: PluginDocumentInfo): void {
    for (const h of [...this.contentChangeHooks]) {
      try {
        const res = h.fn(doc);
        if (res && typeof (res as Promise<void>).catch === "function") {
          void (res as Promise<void>).catch((e) =>
            console.error(`[plugin:${h.pluginId}] onContentChange error:`, e),
          );
        }
      } catch (e) {
        console.error(`[plugin:${h.pluginId}] onContentChange error:`, e);
      }
    }
  }

  /** Remove all contributions registered by a specific plugin. */
  clearPlugin(pluginId: string): void {
    this.commands = this.commands.filter((c) => c.pluginId !== pluginId);
    this.toolbarButtons = this.toolbarButtons.filter((b) => b.pluginId !== pluginId);
    this.fileTreeMenuItems = this.fileTreeMenuItems.filter((m) => m.pluginId !== pluginId);
    this.editorMenuItems = this.editorMenuItems.filter((m) => m.pluginId !== pluginId);
    const extBefore = this.tiptapExtensions.length + this.fenceBlocks.length;
    this.tiptapExtensions = this.tiptapExtensions.filter((e) => e.pluginId !== pluginId);
    this.fenceBlocks = this.fenceBlocks.filter((b) => b.pluginId !== pluginId);
    if (this.tiptapExtensions.length + this.fenceBlocks.length !== extBefore) {
      this.editorSchemaVersion++;
    }
    this.fileOpenHooks = this.fileOpenHooks.filter((h) => h.pluginId !== pluginId);
    this.beforeSaveHooks = this.beforeSaveHooks.filter((h) => h.pluginId !== pluginId);
    this.fileSaveHooks = this.fileSaveHooks.filter((h) => h.pluginId !== pluginId);
    this.contentChangeHooks = this.contentChangeHooks.filter((h) => h.pluginId !== pluginId);
  }
}

/** Shared singleton registry so markdown.ts and ReadOnlyViewer can read fence blocks cleanly. */
export const pluginRegistry = new PluginRegistry();
