import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { SettingsStore } from "$lib/stores/settings.svelte";
import type { AppSettings } from "$lib/ipc/commands";

const mockedInvoke = vi.mocked(invoke);

const BACKEND: AppSettings = {
  theme: "dark",
  fontFamily: "Georgia",
  fontSize: 18,
  tabSize: 2,
  autosaveIntervalMs: 2500,
  showHiddenFiles: true,
  watchPolling: false,
  watchPollIntervalMs: 3000,
  largeFileThresholdKb: 2048,
  enableMath: false,
  enableFootnotes: true,
  autoUpdate: false,
  logLevel: "debug",
  language: "en",
  searchEnabled: true,
  searchMaxFileSizeKb: 512,
  searchRescanIntervalMin: 30,
  searchIncludeHidden: false,
  searchExcludeDirs: [],
  enabledPlugins: [],
};

function stubBackend(settings: AppSettings, fail = false) {
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation(async (cmd: string, _args?: unknown) => {
    if (cmd === "get_settings") {
      if (fail) throw new Error("no tauri");
      return settings;
    }
    if (cmd === "set_settings") {
      return undefined;
    }
    return undefined;
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.style.removeProperty("--editor-font-family");
  document.documentElement.style.removeProperty("--editor-font-size");
  document.documentElement.style.removeProperty("--tab-size");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SettingsStore.load", () => {
  it("loads backend values into state", async () => {
    stubBackend(BACKEND);
    const s = new SettingsStore();
    await s.load();
    expect(s.loaded).toBe(true);
    expect(s.theme).toBe("dark");
    expect(s.fontFamily).toBe("Georgia");
    expect(s.fontSize).toBe(18);
    expect(s.tabSize).toBe(2);
    expect(s.autosaveIntervalMs).toBe(2500);
    expect(s.showHiddenFiles).toBe(true);
    expect(s.enableMath).toBe(false);
    expect(s.logLevel).toBe("debug");
    expect(s.searchEnabled).toBe(true);
    expect(s.searchMaxFileSizeKb).toBe(512);
    expect(s.searchRescanIntervalMin).toBe(30);
    expect(s.searchIncludeHidden).toBe(false);
    expect(s.searchExcludeDirs).toEqual([]);
  });

  it("applies theme and fonts as side effects on load", async () => {
    stubBackend(BACKEND);
    const s = new SettingsStore();
    await s.load();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.getPropertyValue("--editor-font-family")).toBe("Georgia");
    expect(document.documentElement.style.getPropertyValue("--editor-font-size")).toBe("18px");
    expect(document.documentElement.style.getPropertyValue("--tab-size")).toBe("2");
  });

  it("falls back to defaults when the backend is unavailable", async () => {
    stubBackend(BACKEND, true);
    const s = new SettingsStore();
    await s.load();
    expect(s.loaded).toBe(true);
    expect(s.theme).toBe("system");
    expect(s.fontSize).toBe(15);
    expect(s.enableMath).toBe(true);
  });
});

describe("SettingsStore setters", () => {
  it("setTheme updates state and applies immediately", async () => {
    stubBackend(BACKEND);
    const s = new SettingsStore();
    await s.load();
    s.setTheme("light");
    expect(s.theme).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("setFontSize applies the font-size variable", async () => {
    stubBackend(BACKEND);
    const s = new SettingsStore();
    await s.load();
    s.setFontSize(22);
    expect(s.fontSize).toBe(22);
    expect(document.documentElement.style.getPropertyValue("--editor-font-size")).toBe("22px");
  });

  it("setTabSize applies the tab-size variable", async () => {
    stubBackend(BACKEND);
    const s = new SettingsStore();
    await s.load();
    s.setTabSize(8);
    expect(s.tabSize).toBe(8);
    expect(document.documentElement.style.getPropertyValue("--tab-size")).toBe("8");
  });

  it("debounces and persists the payload on change", async () => {
    stubBackend(BACKEND);
    const s = new SettingsStore();
    await s.load();
    mockedInvoke.mockClear();
    s.setFontSize(20);
    // Not persisted yet (debounce pending).
    expect(mockedInvoke).not.toHaveBeenCalledWith("set_settings", expect.anything());
    await vi.advanceTimersByTimeAsync(500);
    expect(mockedInvoke).toHaveBeenCalledWith(
      "set_settings",
      expect.objectContaining({ settings: expect.objectContaining({ fontSize: 20 }) }),
    );
  });

  it("flushSave persists immediately", async () => {
    stubBackend(BACKEND);
    const s = new SettingsStore();
    await s.load();
    s.setLogLevel("trace");
    mockedInvoke.mockClear();
    await s.flushSave();
    expect(mockedInvoke).toHaveBeenCalledWith(
      "set_settings",
      expect.objectContaining({ settings: expect.objectContaining({ logLevel: "trace" }) }),
    );
  });
});

describe("SettingsStore.payload", () => {
  it("reflects the current state", async () => {
    stubBackend(BACKEND);
    const s = new SettingsStore();
    await s.load();
    s.setFontSize(30);
    s.setTheme("light");
    const p = s.payload;
    expect(p.fontSize).toBe(30);
    expect(p.theme).toBe("light");
    // Untouched fields retain loaded values.
    expect(p.fontFamily).toBe("Georgia");
    expect(p.showHiddenFiles).toBe(true);
  });
});

describe("SettingsStore.effectiveTheme", () => {
  it("returns the explicit theme when not system", async () => {
    stubBackend(BACKEND);
    const s = new SettingsStore();
    await s.load();
    expect(s.effectiveTheme).toBe("dark");
    s.setTheme("light");
    expect(s.effectiveTheme).toBe("light");
  });

  it("resolves system to light when matchMedia is unavailable", async () => {
    stubBackend({ ...BACKEND, theme: "system" });
    const s = new SettingsStore();
    await s.load();
    // jsdom has no matchMedia by default, so "system" resolves to "light".
    if (typeof matchMedia === "undefined") {
      expect(s.effectiveTheme).toBe("light");
    }
  });
});
