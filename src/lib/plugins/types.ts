import type { AnyExtension, Editor } from "@tiptap/core";
import type {
  PluginHttpRequest,
  PluginHttpResponse,
  PluginInfo,
  PluginManifest,
} from "$lib/ipc/commands";
import type { TreeNode } from "$lib/ipc/types";
import type { TabKind } from "$lib/stores/session.svelte";

export type {
  PluginHttpRequest,
  PluginHttpResponse,
  PluginInfo,
  PluginManifest,
  PluginSettingOption,
  PluginSettingSchema,
} from "$lib/ipc/commands";

export interface Disposable {
  dispose(): void;
}

export interface PluginDocumentInfo {
  path: string;
  name: string;
  kind: TabKind;
  content: string;
  dirty: boolean;
}

export interface PluginSelectionInfo {
  from: number;
  to: number;
  text: string;
}

export interface PluginCommandDef {
  id: string;
  label: string;
  category?: string;
  /** Keybinding spec, e.g. `"Mod+Alt+G"`. */
  keys?: string;
  /** Optional predicate returning whether the command is enabled. */
  when?: () => boolean;
  run: () => void | Promise<void>;
}

export interface PluginToolbarButtonDef {
  id: string;
  label: string;
  title?: string;
  /** Plain text/emoji or sanitized inline SVG string. */
  icon?: string;
  isActive?: () => boolean;
  isDisabled?: () => boolean;
  onClick: () => void | Promise<void>;
}

export interface PluginFileTreeMenuItemDef {
  id: string;
  label: string;
  when?: (node: TreeNode) => boolean;
  onClick: (node: TreeNode) => void | Promise<void>;
}

export interface PluginEditorContextMenuContext {
  document: PluginDocumentInfo | null;
  selection: PluginSelectionInfo | null;
}

export interface PluginEditorMenuItemDef {
  id: string;
  label: string;
  when?: (ctx: PluginEditorContextMenuContext) => boolean;
  onClick: (ctx: PluginEditorContextMenuContext) => void | Promise<void>;
}

export interface PluginFenceRenderContext {
  theme: "light" | "dark";
}

export interface PluginFenceBlockDef {
  /** Fenced code block info language (e.g. `"chart"`, `"plantuml"`). */
  language: string;
  /** Render the fence source into `container`. May return a cleanup fn. */
  render: (
    source: string,
    container: HTMLElement,
    ctx: PluginFenceRenderContext,
  ) => void | (() => void) | Promise<void | (() => void)>;
}

export interface PluginPromptOptions {
  title: string;
  message?: string;
  placeholder?: string;
  defaultValue?: string;
  multiline?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface PluginConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export type PluginFileOpenHook = (doc: PluginDocumentInfo) => void | Promise<void>;
export type PluginBeforeSaveHook = (
  doc: PluginDocumentInfo,
) => string | void | Promise<string | void>;
export type PluginFileSaveHook = (doc: PluginDocumentInfo) => void | Promise<void>;
export type PluginContentChangeHook = (doc: PluginDocumentInfo) => void | Promise<void>;

export interface PluginContext {
  readonly id: string;
  readonly manifest: PluginManifest;
  readonly appVersion: string;
  commands: {
    register(def: PluginCommandDef): Disposable;
  };
  toolbar: {
    registerButton(def: PluginToolbarButtonDef): Disposable;
  };
  menus: {
    registerFileTreeItem(def: PluginFileTreeMenuItemDef): Disposable;
    registerEditorItem(def: PluginEditorMenuItemDef): Disposable;
  };
  editor: {
    getActiveDocument(): PluginDocumentInfo | null;
    getSelection(): PluginSelectionInfo | null;
    insertText(text: string): void;
    replaceSelection(text: string): void;
    setContent(markdown: string): void;
    getTipTap(): Editor | null;
    registerExtension(ext: AnyExtension): Disposable;
    registerFenceBlock(def: PluginFenceBlockDef): Disposable;
  };
  hooks: {
    onFileOpen(fn: PluginFileOpenHook): Disposable;
    onBeforeSave(fn: PluginBeforeSaveHook): Disposable;
    onFileSave(fn: PluginFileSaveHook): Disposable;
    onContentChange(fn: PluginContentChangeHook): Disposable;
  };
  ui: {
    toast: {
      info(msg: string): void;
      success(msg: string): void;
      error(msg: string): void;
    };
    prompt(opts: PluginPromptOptions): Promise<string | null>;
    confirm(opts: PluginConfirmOptions): Promise<boolean>;
  };
  settings: {
    get<T = unknown>(key: string): T;
    getAll(): Record<string, unknown>;
    set(key: string, value: unknown): Promise<void>;
    onChange(fn: (key: string, value: unknown) => void): Disposable;
  };
  storage: {
    read(): Promise<Record<string, unknown>>;
    write(data: Record<string, unknown>): Promise<void>;
  };
  net: {
    request(req: PluginHttpRequest): Promise<PluginHttpResponse>;
  };
  onCleanup(fn: () => void): void;
}

export interface NibwellPlugin {
  activate(ctx: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}

export interface PluginEntry {
  info: PluginInfo;
  enabled: boolean;
  active: boolean;
  error: string | null;
  settings: Record<string, unknown>;
}
