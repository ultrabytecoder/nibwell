import type { Editor } from "@tiptap/core";
import {
  listPlugins,
  openPluginsDir,
  pluginHttpRequest,
  readPluginCss,
  readPluginData,
  readPluginEntry,
  writePluginData,
} from "$lib/ipc/commands";
import type { PluginInfo, PluginManifest } from "$lib/ipc/commands";
import type { SettingsStore } from "$lib/stores/settings.svelte";
import { toasts } from "$lib/stores/toast.svelte";
import { pluginDialog } from "$lib/stores/plugin-dialog.svelte";
import { setMarkdown } from "$lib/tiptap/serialize";
import { pluginRegistry, type PluginRegistry } from "./registry.svelte";
import type {
  Disposable,
  NibwellPlugin,
  PluginContext,
  PluginDocumentInfo,
  PluginEntry,
  PluginSelectionInfo,
} from "./types";

const APP_VERSION = "0.1.0";

export interface PluginHostBridge {
  getActiveDocument(): PluginDocumentInfo | null;
  getTipTap(): Editor | null;
  applyMarkdown(markdown: string): void;
}

export type ModuleLoader = (url: string) => Promise<Record<string, unknown>>;

/** Build the platform-appropriate custom-protocol URL for a plugin entry module. */
export function pluginModuleUrl(id: string, entry: string, rev: number): string {
  const cleanEntry = entry.replace(/^\/+/, "");
  const isWindows =
    typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent ?? "");
  const origin = isWindows ? "http://nibwell-plugin.localhost" : "nibwell-plugin://localhost";
  return `${origin}/${encodeURIComponent(id)}/${cleanEntry}?v=${rev}`;
}

function defaultSettingsFor(manifest?: PluginManifest): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of manifest?.settings ?? []) {
    if (field.default !== undefined) out[field.key] = field.default;
  }
  return out;
}

function extractPlugin(mod: Record<string, unknown>): NibwellPlugin {
  const candidate = (mod.default ?? mod) as Partial<NibwellPlugin> | undefined;
  if (candidate && typeof candidate.activate === "function") {
    return {
      activate: candidate.activate.bind(candidate),
      deactivate:
        typeof candidate.deactivate === "function"
          ? candidate.deactivate.bind(candidate)
          : undefined,
    };
  }
  throw new Error("Plugin entry module must export `activate(ctx)` (default or named export).");
}

interface ActiveInstance {
  plugin: NibwellPlugin;
  disposables: Disposable[];
  styleEl: HTMLStyleElement | null;
  settingListeners: Set<(key: string, value: unknown) => void>;
}

export class PluginManager {
  entries = $state<PluginEntry[]>([]);
  loading = $state(false);

  readonly registry: PluginRegistry;
  private readonly settingsStore: SettingsStore;
  private readonly bridge: PluginHostBridge;
  private readonly customLoader: ModuleLoader | null;
  private active = new Map<string, ActiveInstance>();
  private revCounter = 0;

  constructor(
    settingsStore: SettingsStore,
    bridge: PluginHostBridge,
    opts?: { registry?: PluginRegistry; loadModule?: ModuleLoader },
  ) {
    this.settingsStore = settingsStore;
    this.bridge = bridge;
    this.registry = opts?.registry ?? pluginRegistry;
    this.customLoader = opts?.loadModule ?? null;
  }

  /** Scan `<app_config_dir>/plugins` and activate all enabled plugins. */
  async discoverAndLoad(): Promise<void> {
    this.loading = true;
    try {
      let infos: PluginInfo[] = [];
      try {
        infos = await listPlugins();
      } catch {
        // Non-Tauri environment (tests / plain browser).
        infos = [];
      }

      const enabledSet = new Set(this.settingsStore.enabledPlugins);
      const nextEntries: PluginEntry[] = [];

      for (const info of infos) {
        let savedData: Record<string, unknown> = {};
        if (!info.error) {
          try {
            savedData = (await readPluginData(info.id)) ?? {};
          } catch {
            savedData = {};
          }
        }
        const mergedSettings = {
          ...defaultSettingsFor(info.manifest),
          ...savedData,
        };
        nextEntries.push({
          info,
          enabled: enabledSet.has(info.id) && !info.error,
          active: this.active.has(info.id),
          error: info.error ?? null,
          settings: mergedSettings,
        });
      }

      this.entries = nextEntries;

      // Deactivate any previously active plugins that were removed or disabled.
      const discoveredIds = new Set(infos.map((i) => i.id));
      for (const id of [...this.active.keys()]) {
        if (!discoveredIds.has(id) || !enabledSet.has(id)) {
          await this.deactivatePlugin(id);
        }
      }

      // Activate enabled plugins that are not yet running.
      for (const entry of this.entries) {
        if (entry.enabled && !entry.error && !this.active.has(entry.info.id)) {
          await this.activatePlugin(entry.info.id);
        }
      }
    } finally {
      this.loading = false;
    }
  }

  /** Toggle a plugin on or off and persist to settings.json. */
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const entry = this.entries.find((e) => e.info.id === id);
    if (!entry) return;
    if (enabled && entry.info.error) return;

    this.settingsStore.setPluginEnabled(id, enabled);
    entry.enabled = enabled;

    if (enabled) {
      await this.activatePlugin(id);
    } else {
      await this.deactivatePlugin(id);
    }
  }

  /** Reload a single plugin (deactivates, re-imports with cache-busting `?v=`, re-activates). */
  async reload(id: string): Promise<void> {
    const entry = this.entries.find((e) => e.info.id === id);
    if (!entry) return;
    await this.deactivatePlugin(id);
    if (entry.enabled && !entry.info.error) {
      await this.activatePlugin(id);
    }
  }

  /** Re-scan disk and reload all enabled plugins. */
  async reloadAll(): Promise<void> {
    for (const id of [...this.active.keys()]) {
      await this.deactivatePlugin(id);
    }
    await this.discoverAndLoad();
  }

  /** Update a single setting value for a plugin (from Settings UI or ctx.settings.set). */
  async updateSetting(id: string, key: string, value: unknown): Promise<void> {
    const entry = this.entries.find((e) => e.info.id === id);
    if (!entry) return;
    const next = { ...entry.settings, [key]: value };
    entry.settings = next;
    try {
      await writePluginData(id, next);
    } catch (e) {
      console.error(`[plugin:${id}] failed to persist settings:`, e);
    }
    const inst = this.active.get(id);
    if (inst) {
      for (const listener of inst.settingListeners) {
        try {
          listener(key, value);
        } catch (e) {
          console.error(`[plugin:${id}] settings.onChange error:`, e);
        }
      }
    }
  }

  async openFolder(): Promise<void> {
    try {
      await openPluginsDir();
    } catch (e) {
      toasts.error(`Could not open plugins folder: ${String(e)}`);
    }
  }

  async disposeAll(): Promise<void> {
    for (const id of [...this.active.keys()]) {
      await this.deactivatePlugin(id);
    }
  }

  private async activatePlugin(id: string): Promise<void> {
    const entry = this.entries.find((e) => e.info.id === id);
    if (!entry || !entry.info.manifest) return;
    if (this.active.has(id)) await this.deactivatePlugin(id);

    const manifest = entry.info.manifest;
    const disposables: Disposable[] = [];
    const settingListeners = new Set<(key: string, value: unknown) => void>();
    let styleEl: HTMLStyleElement | null = null;

    const track = (d: Disposable): Disposable => {
      disposables.push(d);
      return d;
    };

    try {
      // Optional CSS injection.
      if (manifest.styles && typeof document !== "undefined") {
        try {
          const css = await readPluginCss(id);
          if (css) {
            styleEl = document.createElement("style");
            styleEl.dataset.nibwellPlugin = id;
            styleEl.textContent = css;
            document.head.appendChild(styleEl);
          }
        } catch (e) {
          console.warn(`[plugin:${id}] failed to load styles:`, e);
        }
      }

      let mod: Record<string, unknown>;
      if (this.customLoader) {
        const url = pluginModuleUrl(id, manifest.main, ++this.revCounter);
        mod = await this.customLoader(url);
      } else {
        // Load entry source over IPC and import as a Blob ES module URL.
        // This avoids WebKitGTK's custom-URI-scheme CORS/module restrictions
        // and works uniformly across Linux, macOS, and Windows.
        const source = await readPluginEntry(id);
        const blob = new Blob([source], { type: "text/javascript; charset=utf-8" });
        const blobUrl = URL.createObjectURL(blob);
        try {
          mod = (await import(/* @vite-ignore */ blobUrl)) as Record<string, unknown>;
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
      }
      const plugin = extractPlugin(mod);

      const ctx = this.createContext(id, manifest, track, settingListeners);
      await plugin.activate(ctx);

      this.active.set(id, { plugin, disposables, styleEl, settingListeners });
      entry.active = true;
      entry.error = null;
    } catch (e) {
      // Partial activation cleanup: never leak half-registered contributions.
      for (const d of disposables) {
        try {
          d.dispose();
        } catch {
          /* ignore */
        }
      }
      this.registry.clearPlugin(id);
      if (styleEl) styleEl.remove();
      entry.active = false;
      entry.error = e instanceof Error ? e.message : String(e);
      console.error(`[plugin:${id}] activation failed:`, e);
      toasts.error(`Plugin "${manifest.name}" failed to load: ${entry.error}`);
    }
  }

  private async deactivatePlugin(id: string): Promise<void> {
    const inst = this.active.get(id);
    this.active.delete(id);
    if (inst) {
      if (inst.plugin.deactivate) {
        try {
          await inst.plugin.deactivate();
        } catch (e) {
          console.error(`[plugin:${id}] deactivate error:`, e);
        }
      }
      for (const d of inst.disposables) {
        try {
          d.dispose();
        } catch {
          /* ignore */
        }
      }
      if (inst.styleEl) inst.styleEl.remove();
      inst.settingListeners.clear();
    }
    this.registry.clearPlugin(id);
    const entry = this.entries.find((e) => e.info.id === id);
    if (entry) entry.active = false;
  }

  private createContext(
    id: string,
    manifest: PluginManifest,
    track: (d: Disposable) => Disposable,
    settingListeners: Set<(key: string, value: unknown) => void>,
  ): PluginContext {
    const reg = this.registry;
    const bridge = this.bridge;

    return {
      id,
      manifest,
      appVersion: APP_VERSION,
      commands: {
        register: (def) => track(reg.registerCommand(id, def)),
      },
      toolbar: {
        registerButton: (def) => track(reg.registerToolbarButton(id, def)),
      },
      menus: {
        registerFileTreeItem: (def) => track(reg.registerFileTreeMenuItem(id, def)),
        registerEditorItem: (def) => track(reg.registerEditorMenuItem(id, def)),
      },
      editor: {
        getActiveDocument: () => bridge.getActiveDocument(),
        getSelection: (): PluginSelectionInfo | null => {
          const ed = bridge.getTipTap();
          if (!ed || ed.isDestroyed) return null;
          const { from, to } = ed.state.selection;
          const text = ed.state.doc.textBetween(from, to, "\n");
          return { from, to, text };
        },
        insertText: (text: string) => {
          const ed = bridge.getTipTap();
          if (!ed || ed.isDestroyed) return;
          ed.chain().focus().insertContent(text).run();
        },
        replaceSelection: (text: string) => {
          const ed = bridge.getTipTap();
          if (!ed || ed.isDestroyed) return;
          ed.chain().focus().deleteSelection().insertContent(text).run();
        },
        setContent: (markdown: string) => {
          const ed = bridge.getTipTap();
          if (ed && !ed.isDestroyed) {
            setMarkdown(ed, markdown);
          }
          bridge.applyMarkdown(markdown);
        },
        getTipTap: () => bridge.getTipTap(),
        registerExtension: (ext) => track(reg.registerExtension(id, ext)),
        registerFenceBlock: (def) => track(reg.registerFenceBlock(id, def)),
      },
      hooks: {
        onFileOpen: (fn) => track(reg.registerFileOpenHook(id, fn)),
        onBeforeSave: (fn) => track(reg.registerBeforeSaveHook(id, fn)),
        onFileSave: (fn) => track(reg.registerFileSaveHook(id, fn)),
        onContentChange: (fn) => track(reg.registerContentChangeHook(id, fn)),
      },
      ui: {
        toast: {
          info: (msg) => toasts.info(msg),
          success: (msg) => toasts.success(msg),
          error: (msg) => toasts.error(msg),
        },
        prompt: (opts) => pluginDialog.prompt(opts),
        confirm: (opts) => pluginDialog.confirm(opts),
      },
      settings: {
        get: <T = unknown>(key: string): T => {
          const entry = this.entries.find((e) => e.info.id === id);
          return entry?.settings[key] as T;
        },
        getAll: () => {
          const entry = this.entries.find((e) => e.info.id === id);
          return { ...(entry?.settings ?? {}) };
        },
        set: (key, value) => this.updateSetting(id, key, value),
        onChange: (fn) => {
          settingListeners.add(fn);
          return track({
            dispose: () => {
              settingListeners.delete(fn);
            },
          });
        },
      },
      storage: {
        read: () => readPluginData(id),
        write: (data) => writePluginData(id, data),
      },
      net: {
        request: (req) => pluginHttpRequest(req),
      },
      onCleanup: (fn) => {
        track({ dispose: fn });
      },
    };
  }
}
