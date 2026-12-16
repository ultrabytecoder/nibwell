import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import { invoke } from "@tauri-apps/api/core";
import { ancestorChain, FileTreeStore } from "$lib/stores/filetree.svelte";
import type { TreeNode } from "$lib/ipc/types";

const mockedInvoke = vi.mocked(invoke);

function dir(path: string): TreeNode {
  return { path, name: path.split("/").filter(Boolean).pop() ?? path, isDir: true, children: null };
}
function file(path: string): TreeNode {
  return { path, name: path.split("/").filter(Boolean).pop() ?? path, isDir: false };
}

beforeEach(() => {
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    const a = args as Record<string, string> | undefined;
    switch (cmd) {
      case "fs_roots":
        return ["/"];
      case "home_dir":
        return "/home";
      case "list_dir":
        if (a?.path === "/") return [dir("/home"), dir("/tmp")];
        if (a?.path === "/home") return [file("/home/a.md"), dir("/home/proj")];
        return [];
      default:
        return undefined;
    }
  });
});

describe("FileTreeStore", () => {
  it("loads roots", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    expect(store.roots).toHaveLength(1);
    expect(store.roots[0].path).toBe("/");
    expect(store.roots[0].isDir).toBe(true);
  });

  it("expands lazily, watching the directory", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    await store.toggle(store.roots[0]);
    expect("/" in store.expanded).toBe(true);
    expect(mockedInvoke).toHaveBeenCalledWith("watch_dir", { path: "/" });
    expect(store.children["/"]).toHaveLength(2);
  });

  it("collapses and stops watching", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    await store.toggle(store.roots[0]);
    await store.toggle(store.roots[0]);
    expect("/" in store.expanded).toBe(false);
    expect(mockedInvoke).toHaveBeenCalledWith("unwatch_dir", { path: "/" });
  });

  it("flattens visible rows with depth and applies filter", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    await store.toggle(store.roots[0]);

    const all = store.visible();
    expect(all.map((r) => r.node.name)).toEqual(["/", "home", "tmp"]);
    expect(all.map((r) => r.depth)).toEqual([0, 1, 1]);

    store.filter = "ho";
    const filtered = store.visible();
    expect(filtered.map((r) => r.node.name)).toEqual(["/", "home"]);
  });

  it("applies fs events by reloading the affected parent", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    await store.toggle(store.roots[0]);
    const home = store.children["/"][0];
    await store.toggle(home);

    mockedInvoke.mockClear();
    await store.applyFsEvents([{ path: "/home/a.md", kind: "modified" }]);
    expect(mockedInvoke).toHaveBeenCalledWith(
      "list_dir",
      expect.objectContaining({ path: "/home" }),
    );
    // Unloaded parents are ignored.
    mockedInvoke.mockClear();
    await store.applyFsEvents([{ path: "/var/log/x.log", kind: "created" }]);
    expect(mockedInvoke).not.toHaveBeenCalled();
  });

  it("openHome expands the home folder and its ancestors", async () => {
    const store = new FileTreeStore();
    await store.openHome();
    // home is "/home"; the chain is ["/", "/home"].
    expect(Object.keys(store.expanded).sort()).toEqual(["/", "/home"]);
    expect(store.children["/"]?.some((n) => n.path === "/home")).toBe(true);
    expect(store.children["/home"]?.some((n) => n.path === "/home/a.md")).toBe(true);
    // Each expanded dir is watched.
    expect(mockedInvoke).toHaveBeenCalledWith("watch_dir", { path: "/" });
    expect(mockedInvoke).toHaveBeenCalledWith("watch_dir", { path: "/home" });
  });

  it("openHome is a no-op when the home dir is unavailable", async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "home_dir") return null;
      return undefined;
    });
    const store = new FileTreeStore();
    await store.openHome();
    expect(Object.keys(store.expanded)).toHaveLength(0);
  });
});

describe("FileTreeStore.revealInTree", () => {
  // Deeper fixture than the top-level mock: /home/proj holds the target file.
  beforeEach(() => {
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      const a = args as Record<string, string> | undefined;
      switch (cmd) {
        case "fs_roots":
          return ["/"];
        case "list_dir":
          if (a?.path === "/") return [dir("/home"), dir("/tmp")];
          if (a?.path === "/home") return [file("/home/a.md"), dir("/home/proj")];
          if (a?.path === "/home/proj") return [file("/home/proj/notes.md"), dir("/home/proj/src")];
          return [];
        default:
          return undefined;
      }
    });
  });

  it("expands the path's ancestors, selects the file and sets the scroll target", async () => {
    const store = new FileTreeStore();
    await store.loadRoots(); // roots are loaded at app startup
    await store.revealInTree("/home/proj/notes.md");

    // Every ancestor (and the containing folder) is expanded.
    expect(Object.keys(store.expanded).sort()).toEqual(["/", "/home", "/home/proj"]);
    // The containing folder was enumerated and holds the file.
    expect(store.children["/home/proj"]?.some((n) => n.path === "/home/proj/notes.md")).toBe(true);
    // The file is selected (highlighted) and flagged for scrolling.
    expect(store.selected).toBe("/home/proj/notes.md");
    expect(store.scrollToPath).toBe("/home/proj/notes.md");
    // The file is a visible row.
    expect(store.visible().some((r) => r.node.path === "/home/proj/notes.md")).toBe(true);
    // Each expanded dir is watched.
    expect(mockedInvoke).toHaveBeenCalledWith("watch_dir", { path: "/" });
    expect(mockedInvoke).toHaveBeenCalledWith("watch_dir", { path: "/home" });
    expect(mockedInvoke).toHaveBeenCalledWith("watch_dir", { path: "/home/proj" });
  });

  it("is idempotent: re-revealing does not collapse already-expanded dirs", async () => {
    const store = new FileTreeStore();
    await store.revealInTree("/home/proj/notes.md");
    const afterFirst = Object.keys(store.expanded).sort();

    await store.revealInTree("/home/proj/notes.md");

    expect(Object.keys(store.expanded).sort()).toEqual(afterFirst);
    expect(Object.keys(store.expanded).sort()).toEqual(["/", "/home", "/home/proj"]);
    expect(store.selected).toBe("/home/proj/notes.md");
    expect(store.scrollToPath).toBe("/home/proj/notes.md");
  });

  it("leaves already-expanded ancestors untouched (does not toggle them closed)", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    // Manually expand the whole chain first, as a user clicking down would.
    await store.toggle(store.roots[0]); // "/"
    await store.toggle(store.children["/"][0]); // "/home"
    await store.toggle(store.children["/home"].find((n) => n.path === "/home/proj")!);

    await store.revealInTree("/home/proj/notes.md");

    // A toggle-based implementation would have collapsed these; reveal must not.
    expect(Object.keys(store.expanded).sort()).toEqual(["/", "/home", "/home/proj"]);
  });
});

describe("FileTreeStore.moveDirState (folder rename)", () => {
  it("moves expansion and watch, rewriting the cached children's paths", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    await store.toggle(store.roots[0]); // "/" → [home, tmp]
    await store.toggle(store.children["/"][0]); // "/home" → [a.md, proj]
    expect("/home" in store.expanded).toBe(true);

    mockedInvoke.mockClear();
    store.moveDirState("/home", "/home2");

    expect("/home" in store.expanded).toBe(false);
    expect("/home2" in store.expanded).toBe(true);
    expect(mockedInvoke).toHaveBeenCalledWith("unwatch_dir", { path: "/home" });
    expect(mockedInvoke).toHaveBeenCalledWith("watch_dir", { path: "/home2" });
    expect("/home" in store.children).toBe(false);
    expect(store.children["/home2"].map((n) => n.path)).toEqual(["/home2/a.md", "/home2/proj"]);
  });

  it("carries over cached children of a collapsed-but-loaded dir (no watch churn)", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    await store.toggle(store.roots[0]); // expand "/"
    await store.toggle(store.children["/"][0]); // expand "/home"
    await store.toggle(store.children["/"][0]); // collapse again (children kept)

    mockedInvoke.mockClear();
    store.moveDirState("/home", "/home2");

    expect("/home2" in store.expanded).toBe(false); // was collapsed
    expect(mockedInvoke).not.toHaveBeenCalled(); // no watch changes
    expect(store.children["/home2"].map((n) => n.path)).toEqual(["/home2/a.md", "/home2/proj"]);
  });

  it("is a no-op for a dir that was never loaded", () => {
    const store = new FileTreeStore();
    store.moveDirState("/nowhere", "/nowhere2");
    expect(Object.keys(store.expanded)).toHaveLength(0);
    expect(Object.keys(store.children)).toHaveLength(0);
  });
});

describe("FileTreeStore.removeDirState (folder delete)", () => {
  it("clears expansion, cached children and the watch for the dir", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    await store.toggle(store.roots[0]); // expand "/"
    await store.toggle(dir("/tmp")); // expand "/tmp" (children + watch)
    mockedInvoke.mockClear();

    store.removeDirState("/tmp");

    expect("/tmp" in store.expanded).toBe(false);
    expect("/tmp" in store.children).toBe(false);
    expect(mockedInvoke).toHaveBeenCalledWith("unwatch_dir", { path: "/tmp" });
  });

  it("leaves the parent and sibling dirs untouched", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    await store.toggle(store.roots[0]);
    await store.toggle(dir("/tmp"));
    await store.toggle(dir("/home"));

    store.removeDirState("/tmp");

    expect("/" in store.expanded).toBe(true);
    expect(store.children["/"]).toHaveLength(2);
    expect("/home" in store.expanded).toBe(true);
    expect("/home" in store.children).toBe(true);
  });

  it("does not touch a sibling sharing the name prefix", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    await store.toggle(store.roots[0]);
    await store.toggle(dir("/tmp"));

    store.removeDirState("/tm");

    expect("/tmp" in store.expanded).toBe(true);
    expect("/tmp" in store.children).toBe(true);
  });

  it("clears nested loaded dirs under the deleted dir", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    await store.toggle(store.roots[0]); // "/"
    await store.toggle(dir("/home")); // /home expanded
    await store.toggle(dir("/home/proj")); // /home/proj expanded (loaded, empty)
    mockedInvoke.mockClear();

    store.removeDirState("/home");

    expect("/home" in store.expanded).toBe(false);
    expect("/home" in store.children).toBe(false);
    expect("/home/proj" in store.expanded).toBe(false);
    expect("/home/proj" in store.children).toBe(false);
    expect(mockedInvoke).toHaveBeenCalledWith("unwatch_dir", { path: "/home" });
    expect(mockedInvoke).toHaveBeenCalledWith("unwatch_dir", { path: "/home/proj" });
  });

  it("is a no-op for a dir that was never loaded", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    await store.toggle(store.roots[0]);

    store.removeDirState("/never"); // must not throw or change state

    expect("/" in store.expanded).toBe(true);
  });
});

describe("ancestorChain", () => {
  it("posix path from root", () => {
    expect(ancestorChain("/home/me")).toEqual(["/", "/home", "/home/me"]);
  });
  it("single segment", () => {
    expect(ancestorChain("/home")).toEqual(["/", "/home"]);
  });
  it("trailing slash is ignored", () => {
    expect(ancestorChain("/home/me/")).toEqual(["/", "/home", "/home/me"]);
  });
  it("windows path", () => {
    expect(ancestorChain("C:\\Users\\me")).toEqual(["C:\\", "C:\\Users", "C:\\Users\\me"]);
  });
});
