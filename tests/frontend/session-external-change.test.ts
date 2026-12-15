import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));
vi.mock("@tauri-apps/plugin-store", () => ({
  Store: { load: vi.fn(async () => ({ get: vi.fn(async () => null), set: vi.fn() })) },
}));

import { invoke } from "@tauri-apps/api/core";
import { SessionStore } from "$lib/stores/session.svelte";

const mockedInvoke = vi.mocked(invoke);
const META = { size: 11, modified: "2026-01-01T00:00:00.000Z" };
const PATH = "/docs/x.md";
const TMP = "/docs/.x.md.nibwell-tmp";

function mockRead(content: string): void {
  mockedInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === "read_file") {
      return { content, encoding: "utf-8", metadata: META };
    }
    return undefined;
  });
}

/** Open `PATH` as a clean tab whose disk content is `diskContent`. */
async function openCleanTab(store: SessionStore, diskContent: string): Promise<void> {
  mockRead(diskContent);
  await store.openFile(PATH);
}

describe("handleExternalChange rename semantics", () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
  });

  it("treats the app's own atomic save (tmp -> target) as a no-op, not an external move", async () => {
    const store = new SessionStore();
    await openCleanTab(store, "hello world");
    const tab = store.tabAt(PATH)!;
    expect(tab.error).toBeNull();

    // What the watcher emitted for our own save before the fix: a rename
    // whose target is the open path (source = the scratch file).
    await store.handleExternalChange([{ path: PATH, kind: "renamed", oldPath: TMP }]);

    // Content unchanged → the tab must stay clean, no "moved externally".
    expect(tab.error).toBeNull();
    expect(tab.conflict).toBe(false);
    expect(tab.content).toBe("hello world");
  });

  it("still flags a genuine external rename away from the open path", async () => {
    const store = new SessionStore();
    await openCleanTab(store, "hello world");
    const tab = store.tabAt(PATH)!;

    await store.handleExternalChange([{ path: "/docs/y.md", kind: "renamed", oldPath: PATH }]);

    expect(tab.error).toBe("File was renamed or moved externally. Reopen it from the tree.");
  });

  it("treats a rename onto the open path with new content as a content change", async () => {
    const store = new SessionStore();
    await openCleanTab(store, "hello world");
    const tab = store.tabAt(PATH)!;

    // Another file was renamed onto our path: the file still exists at
    // `PATH`, just with different content → silent reload for a clean tab.
    mockRead("new content");
    await store.handleExternalChange([{ path: PATH, kind: "renamed", oldPath: "/docs/other.md" }]);

    expect(tab.error).toBeNull();
    expect(tab.conflict).toBe(false);
    expect(tab.content).toBe("new content");
  });

  it("flags a rename onto the open path as a conflict when the tab is dirty", async () => {
    const store = new SessionStore();
    await openCleanTab(store, "hello world");
    const tab = store.tabAt(PATH)!;
    tab.content = "edited by user"; // make the tab dirty

    mockRead("new content");
    await store.handleExternalChange([{ path: PATH, kind: "renamed", oldPath: "/docs/other.md" }]);

    expect(tab.error).toBeNull();
    expect(tab.conflict).toBe(true);
    expect(tab.diskContentAtConflict).toBe("new content");
  });

  it("still flags an external delete", async () => {
    const store = new SessionStore();
    await openCleanTab(store, "hello world");
    const tab = store.tabAt(PATH)!;

    await store.handleExternalChange([{ path: PATH, kind: "removed" }]);

    expect(tab.error).toBe("File was deleted externally.");
  });
});
