import { getSettings, setSettings } from "$lib/ipc/commands";
import type { AppSettings, LogLevel, ThemeMode } from "$lib/ipc/commands";
import { setAppTheme } from "$lib/utils/mermaid";

/** Debounce before persisting a settings change. */
const SAVE_MS = 500;

const DEFAULTS: AppSettings = {
  theme: "system",
  fontFamily: "ui-sans-serif, system-ui, sans-serif",
  fontSize: 15,
  tabSize: 4,
  autosaveIntervalMs: 1500,
  showHiddenFiles: false,
  watchPolling: false,
  watchPollIntervalMs: 2000,
  largeFileThresholdKb: 1024,
  enableMath: true,
  enableFootnotes: true,
  autoUpdate: true,
  logLevel: "info",
  language: "en",
  searchEnabled: true,
  searchMaxFileSizeKb: 512,
  searchRescanIntervalMin: 30,
  searchIncludeHidden: false,
  searchExcludeDirs: [],
  enabledPlugins: [],
};

/**
 * Reactive application settings. Loads from the backend on startup,
 * applies side effects (theme, fonts) immediately, and persists changes
 * debounced. In non-Tauri environments (tests, plain browser) it silently
 * keeps the defaults.
 */
export class SettingsStore {
  /** True once the initial load finished (or failed). */
  loaded = $state(false);

  theme = $state<ThemeMode>(DEFAULTS.theme);
  fontFamily = $state(DEFAULTS.fontFamily);
  fontSize = $state(DEFAULTS.fontSize);
  tabSize = $state(DEFAULTS.tabSize);
  autosaveIntervalMs = $state(DEFAULTS.autosaveIntervalMs);
  showHiddenFiles = $state(DEFAULTS.showHiddenFiles);
  watchPolling = $state(DEFAULTS.watchPolling);
  watchPollIntervalMs = $state(DEFAULTS.watchPollIntervalMs);
  largeFileThresholdKb = $state(DEFAULTS.largeFileThresholdKb);
  enableMath = $state(DEFAULTS.enableMath);
  enableFootnotes = $state(DEFAULTS.enableFootnotes);
  autoUpdate = $state(DEFAULTS.autoUpdate);
  logLevel = $state<LogLevel>(DEFAULTS.logLevel);
  language = $state(DEFAULTS.language);
  searchEnabled = $state(DEFAULTS.searchEnabled);
  searchMaxFileSizeKb = $state(DEFAULTS.searchMaxFileSizeKb);
  searchRescanIntervalMin = $state(DEFAULTS.searchRescanIntervalMin);
  searchIncludeHidden = $state(DEFAULTS.searchIncludeHidden);
  searchExcludeDirs = $state<string[]>(DEFAULTS.searchExcludeDirs);
  enabledPlugins = $state<string[]>(DEFAULTS.enabledPlugins);

  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private mediaQuery: MediaQueryList | null = null;
  private onMediaChange: ((e: MediaQueryListEvent) => void) | null = null;

  /** Load settings from the backend and apply them. Safe to call once. */
  async load(): Promise<void> {
    let s: AppSettings;
    try {
      s = await getSettings();
    } catch {
      s = DEFAULTS; // non-Tauri environment
    }
    this.theme = s.theme;
    this.fontFamily = s.fontFamily;
    this.fontSize = s.fontSize;
    this.tabSize = s.tabSize;
    this.autosaveIntervalMs = s.autosaveIntervalMs;
    this.showHiddenFiles = s.showHiddenFiles;
    this.watchPolling = s.watchPolling;
    this.watchPollIntervalMs = s.watchPollIntervalMs;
    this.largeFileThresholdKb = s.largeFileThresholdKb;
    this.enableMath = s.enableMath;
    this.enableFootnotes = s.enableFootnotes;
    this.autoUpdate = s.autoUpdate;
    this.logLevel = s.logLevel;
    this.language = s.language;
    this.searchEnabled = s.searchEnabled;
    this.searchMaxFileSizeKb = s.searchMaxFileSizeKb;
    this.searchRescanIntervalMin = s.searchRescanIntervalMin;
    this.searchIncludeHidden = s.searchIncludeHidden;
    this.searchExcludeDirs = s.searchExcludeDirs;
    this.enabledPlugins = s.enabledPlugins ?? [];
    this.applyTheme();
    this.applyFont();
    this.loaded = true;
  }

  /** The current value as the backend payload. */
  get payload(): AppSettings {
    return {
      theme: this.theme,
      fontFamily: this.fontFamily,
      fontSize: this.fontSize,
      tabSize: this.tabSize,
      autosaveIntervalMs: this.autosaveIntervalMs,
      showHiddenFiles: this.showHiddenFiles,
      watchPolling: this.watchPolling,
      watchPollIntervalMs: this.watchPollIntervalMs,
      largeFileThresholdKb: this.largeFileThresholdKb,
      enableMath: this.enableMath,
      enableFootnotes: this.enableFootnotes,
      autoUpdate: this.autoUpdate,
      logLevel: this.logLevel,
      language: this.language,
      searchEnabled: this.searchEnabled,
      searchMaxFileSizeKb: this.searchMaxFileSizeKb,
      searchRescanIntervalMin: this.searchRescanIntervalMin,
      searchIncludeHidden: this.searchIncludeHidden,
      searchExcludeDirs: this.searchExcludeDirs,
      enabledPlugins: this.enabledPlugins,
    };
  }

  // --- setters (apply + debounced persist) --------------------------------

  setTheme(theme: ThemeMode): void {
    this.theme = theme;
    this.applyTheme();
    this.scheduleSave();
  }

  setFontFamily(v: string): void {
    this.fontFamily = v;
    this.applyFont();
    this.scheduleSave();
  }

  setFontSize(v: number): void {
    this.fontSize = v;
    this.applyFont();
    this.scheduleSave();
  }

  setTabSize(v: number): void {
    this.tabSize = v;
    this.applyFont();
    this.scheduleSave();
  }

  setAutosaveIntervalMs(v: number): void {
    this.autosaveIntervalMs = v;
    this.scheduleSave();
  }

  setShowHiddenFiles(v: boolean): void {
    this.showHiddenFiles = v;
    this.scheduleSave();
  }

  setWatchPolling(v: boolean): void {
    this.watchPolling = v;
    this.scheduleSave();
  }

  setWatchPollIntervalMs(v: number): void {
    this.watchPollIntervalMs = v;
    this.scheduleSave();
  }

  setLargeFileThresholdKb(v: number): void {
    this.largeFileThresholdKb = v;
    this.scheduleSave();
  }

  setEnableMath(v: boolean): void {
    this.enableMath = v;
    this.scheduleSave();
  }

  setEnableFootnotes(v: boolean): void {
    this.enableFootnotes = v;
    this.scheduleSave();
  }

  setAutoUpdate(v: boolean): void {
    this.autoUpdate = v;
    this.scheduleSave();
  }

  setLogLevel(v: LogLevel): void {
    this.logLevel = v;
    this.scheduleSave();
  }

  setLanguage(v: string): void {
    this.language = v;
    this.scheduleSave();
  }

  setSearchEnabled(v: boolean): void {
    this.searchEnabled = v;
    this.scheduleSave();
  }

  setSearchMaxFileSizeKb(v: number): void {
    this.searchMaxFileSizeKb = v;
    this.scheduleSave();
  }

  setSearchRescanIntervalMin(v: number): void {
    this.searchRescanIntervalMin = v;
    this.scheduleSave();
  }

  setSearchIncludeHidden(v: boolean): void {
    this.searchIncludeHidden = v;
    this.scheduleSave();
  }

  setSearchExcludeDirs(v: string[]): void {
    this.searchExcludeDirs = v;
    this.scheduleSave();
  }

  setEnabledPlugins(v: string[]): void {
    this.enabledPlugins = [...new Set(v)].sort();
    this.scheduleSave();
  }

  setPluginEnabled(id: string, enabled: boolean): void {
    const next = new Set(this.enabledPlugins);
    if (enabled) next.add(id);
    else next.delete(id);
    this.enabledPlugins = [...next].sort();
    void this.flushSave();
  }

  // --- side effects ---------------------------------------------------------

  /** Effective theme after resolving "system" via the OS preference. */
  get effectiveTheme(): "light" | "dark" {
    if (this.theme !== "system") return this.theme;
    return typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  private applyTheme(): void {
    if (typeof document === "undefined") return;
    document.documentElement.dataset.theme = this.effectiveTheme;
    // Re-render mermaid diagrams for the new theme (the store is the only
    // writer of data-theme).
    setAppTheme(this.effectiveTheme);
    // Track OS changes only while in "system" mode.
    if (typeof matchMedia === "undefined") return;
    if (this.theme === "system" && !this.mediaQuery) {
      this.mediaQuery = matchMedia("(prefers-color-scheme: dark)");
      this.onMediaChange = () => this.applyTheme();
      this.mediaQuery.addEventListener("change", this.onMediaChange);
    } else if (this.theme !== "system" && this.mediaQuery) {
      this.mediaQuery.removeEventListener("change", this.onMediaChange!);
      this.mediaQuery = null;
      this.onMediaChange = null;
    }
  }

  private applyFont(): void {
    if (typeof document === "undefined") return;
    const root = document.documentElement.style;
    root.setProperty("--editor-font-family", this.fontFamily);
    root.setProperty("--editor-font-size", `${this.fontSize}px`);
    root.setProperty("--tab-size", String(this.tabSize));
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void setSettings(this.payload).catch(() => {
        /* non-Tauri environment */
      });
    }, SAVE_MS);
  }

  /** Flush any pending save (for tests). */
  flushSave(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    return setSettings(this.payload).catch(() => {
      /* non-Tauri environment */
    });
  }

  /** Release the media-query listener (component unmount). */
  destroy(): void {
    if (this.mediaQuery && this.onMediaChange) {
      this.mediaQuery.removeEventListener("change", this.onMediaChange);
      this.mediaQuery = null;
      this.onMediaChange = null;
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }
}
