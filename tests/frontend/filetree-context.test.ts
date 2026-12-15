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

function file(path: string): TreeNode {
  return { path, name: path.split("/").pop() ?? path, isDir: false, children: null };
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
        if (a?.path === "/tmp") return [file("/tmp/notes.md")];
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

function rowByLabel(label: string): HTMLElement {
  const rows = Array.from(target.querySelectorAll<HTMLElement>('[role="treeitem"]'));
  const row = rows.find((r) => r.querySelector(".name")?.textContent === label);
  if (!row) throw new Error(`row "${label}" not found`);
  return row;
}

function mountTreeWithHandler(store: FileTreeStore) {
  const handler = vi.fn();
  // Svelte 5: `createEventDispatcher` events are passed via `mount`'s `events`
  // option (what the `on:event` markup syntax compiles to).
  component = mount(FileTree, {
    target,
    props: { store },
    events: { treecontextmenu: (e: CustomEvent) => handler(e) },
  });
  return handler;
}

function contextmenu(el: HTMLElement, x = 123, y = 45): MouseEvent {
  const e = new MouseEvent("contextmenu", {
    clientX: x,
    clientY: y,
    bubbles: true,
    cancelable: true,
  });
  el.dispatchEvent(e);
  return e;
}

describe("FileTree context menu dispatch", () => {
  it("right-click on a directory dispatches treecontextmenu with node and coords", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    await store.toggle(store.roots[0]); // expand "/" → home, tmp
    await store.toggle(dir("/tmp")); // expand "/tmp" → notes.md

    const handler = mountTreeWithHandler(store);
    await tick();

    const e = contextmenu(rowByLabel("tmp"), 111, 222);
    await tick();

    expect(e.defaultPrevented).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
    const detail = handler.mock.calls[0][0].detail;
    expect(detail.node.path).toBe("/tmp");
    expect(detail.node.isDir).toBe(true);
    expect(detail.x).toBe(111);
    expect(detail.y).toBe(222);
  });

  it("right-click on a file dispatches treecontextmenu with the file node", async () => {
    const store = new FileTreeStore();
    await store.loadRoots();
    await store.toggle(store.roots[0]);
    await store.toggle(dir("/tmp"));

    const handler = mountTreeWithHandler(store);
    await tick();

    const e = contextmenu(rowByLabel("notes.md"), 111, 222);
    await tick();

    expect(e.defaultPrevented).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
    const detail = handler.mock.calls[0][0].detail;
    expect(detail.node.path).toBe("/tmp/notes.md");
    expect(detail.node.isDir).toBe(false);
    expect(detail.x).toBe(111);
    expect(detail.y).toBe(222);
  });
});
