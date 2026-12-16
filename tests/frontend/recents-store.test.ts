import { beforeEach, describe, expect, it, vi } from "vitest";

const setMock = vi.fn();
const getMock = vi.fn();
vi.mock("@tauri-apps/plugin-store", () => ({
  Store: {
    load: vi.fn(async () => ({ get: getMock, set: setMock })),
  },
}));

import { RecentsStore } from "$lib/stores/recents.svelte";
import type { RecentEntry } from "$lib/utils/recents";

let existing: RecentEntry[];

beforeEach(() => {
  setMock.mockReset();
  getMock.mockReset();
  existing = [
    { path: "/a/notes.md", name: "notes.md", lastOpened: "2026-01-01T00:00:00.000Z" },
    { path: "/b/other.md", name: "other.md", lastOpened: "2026-01-01T00:00:00.000Z" },
  ];
  getMock.mockImplementation(async (key: string) => (key === "recentFiles" ? existing : null));
});

describe("RecentsStore.renamePath", () => {
  it("re-keys the matching entry (path + name) and persists", async () => {
    const s = new RecentsStore();
    await s.load();

    await s.renamePath("/a/notes.md", "/a/final.md");

    expect(s.entries.map((e) => e.path)).toEqual(["/a/final.md", "/b/other.md"]);
    expect(s.entries[0].name).toBe("final.md");
    // Unrelated entries untouched (same lastOpened).
    expect(s.entries[1]).toEqual(existing[1]);
    expect(setMock).toHaveBeenCalledTimes(1);
    expect(setMock.mock.calls[0][0]).toBe("recentFiles");
    expect(setMock.mock.calls[0][1]).toEqual(s.entries);
  });

  it("derives the display name for Windows separators", async () => {
    const s = new RecentsStore();
    existing = [{ path: "C:\\docs\\a.md", name: "a.md", lastOpened: "2026-01-01T00:00:00.000Z" }];
    await s.load();

    await s.renamePath("C:\\docs\\a.md", "C:\\docs\\b.md");

    expect(s.entries[0].path).toBe("C:\\docs\\b.md");
    expect(s.entries[0].name).toBe("b.md");
  });

  it("a folder rename re-keys entries underneath it", async () => {
    const s = new RecentsStore();
    existing = [
      { path: "/docs/inner.md", name: "inner.md", lastOpened: "2026-01-01T00:00:00.000Z" },
      { path: "/docs2/sibling.md", name: "sibling.md", lastOpened: "2026-01-01T00:00:00.000Z" },
    ];
    await s.load();

    await s.renamePath("/docs", "/docs2-renamed");

    expect(s.entries.map((e) => e.path)).toEqual(["/docs2-renamed/inner.md", "/docs2/sibling.md"]);
    expect(s.entries[0].name).toBe("inner.md");
    expect(setMock).toHaveBeenCalledTimes(1);
  });

  it("is a no-op (no persist) when the path is not in the list", async () => {
    const s = new RecentsStore();
    await s.load();

    await s.renamePath("/nope.md", "/x.md");

    expect(setMock).not.toHaveBeenCalled();
    expect(s.entries).toEqual(existing);
  });
});

describe("RecentsStore.removeUnder", () => {
  it("drops the dir itself and everything under it, and persists", async () => {
    existing = [
      { path: "/a/notes.md", name: "notes.md", lastOpened: "2026-01-01T00:00:00.000Z" },
      { path: "/a/sub/deep.md", name: "deep.md", lastOpened: "2026-01-01T00:00:00.000Z" },
      { path: "/b/other.md", name: "other.md", lastOpened: "2026-01-01T00:00:00.000Z" },
    ];
    const s = new RecentsStore();
    await s.load();

    await s.removeUnder("/a");

    expect(s.entries.map((e) => e.path)).toEqual(["/b/other.md"]);
    expect(setMock).toHaveBeenCalledTimes(1);
    expect(setMock.mock.calls[0][0]).toBe("recentFiles");
  });

  it("is a no-op (no persist) when nothing matches", async () => {
    const s = new RecentsStore();
    await s.load();

    await s.removeUnder("/zzz");

    expect(s.entries.map((e) => e.path)).toEqual(["/a/notes.md", "/b/other.md"]);
    expect(setMock).not.toHaveBeenCalled();
  });
});
