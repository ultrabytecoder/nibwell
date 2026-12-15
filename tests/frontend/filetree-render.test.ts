import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import { mount, tick, unmount } from "svelte";
import { invoke } from "@tauri-apps/api/core";
import FileTree from "$lib/components/FileTree.svelte";
import { FileTreeStore } from "$lib/stores/filetree.svelte";
import type { TreeNode } from "$lib/ipc/types";

const mockedInvoke = vi.mocked(invoke);

// jsdom has no ResizeObserver (FileTree measures its viewport with one).
class RO {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as Record<string, unknown>).ResizeObserver = RO;

function dir(path: string): TreeNode {
  return { path, name: path.split("/").filter(Boolean).pop() ?? path, isDir: true, children: null };
}

beforeEach(() => {
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    const a = args as Record<string, string> | undefined;
    switch (cmd) {
      case "fs_roots":
        return ["/"];
      case "list_dir":
        if (a?.path === "/") return [dir("/home"), dir("/tmp")];
        return [];
      default:
        return undefined;
    }
  });
});

let target: HTMLElement;
let component: unknown;

beforeEach(() => {
  target = document.createElement("div");
  document.body.appendChild(target);
});

afterEach(() => {
  unmount(component as Parameters<typeof unmount>[0]);
  target.remove();
});

function mountTree(store: FileTreeStore) {
  component = mount(FileTree, { target, props: { store } });
}

describe("FileTree rendering (reactivity)", () => {
  it("expanding a root renders its children without refresh", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();

    mountTree(store);
    await tick();

    let rows = target.querySelectorAll('[role="treeitem"]');
    expect(rows.length).toBe(1); // only "/"

    await store.toggle(store.roots[0]);
    await tick();

    rows = target.querySelectorAll('[role="treeitem"]');
    expect(rows.length).toBe(3); // "/", "home", "tmp"
  });

  it("collapsing a root hides its children", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();

    mountTree(store);
    await tick();

    await store.toggle(store.roots[0]);
    await tick();
    expect(target.querySelectorAll('[role="treeitem"]').length).toBe(3);

    await store.toggle(store.roots[0]);
    await tick();
    expect(target.querySelectorAll('[role="treeitem"]').length).toBe(1);
  });

  it("consumes the reveal scroll target and renders the revealed file", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    mountTree(store);
    await tick();

    // Make the target file exist under /home.
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      const a = args as Record<string, string> | undefined;
      switch (cmd) {
        case "fs_roots":
          return ["/"];
        case "list_dir":
          if (a?.path === "/") return [dir("/home")];
          if (a?.path === "/home")
            return [{ path: "/home/a.md", name: "a.md", isDir: false }];
          return [];
        default:
          return undefined;
      }
    });

    await store.revealInTree("/home/a.md");
    await tick();
    await tick();

    // The one-shot scroll signal was consumed by the tree view (no re-fire).
    expect(store.scrollToPath).toBeNull();
    // The revealed file is selected, visible, and rendered as a row.
    expect(store.selected).toBe("/home/a.md");
    expect(store.visible().some((r) => r.node.path === "/home/a.md")).toBe(true);
    expect(
      target.querySelector('[role="treeitem"][aria-selected="true"] .name')?.textContent,
    ).toBe("a.md");
  });
});
