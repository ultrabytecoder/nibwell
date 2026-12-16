import { describe, expect, it } from "vitest";
import { treeMenuItems } from "$lib/utils/tree-menu";
import type { TreeNode } from "$lib/ipc/types";

function dir(path: string): TreeNode {
  return { path, name: path.split(/[\\/]/).filter(Boolean).pop() ?? path, isDir: true, children: null };
}
function file(path: string): TreeNode {
  return { path, name: path.split(/[\\/]/).pop() ?? path, isDir: false, children: null };
}

describe("treeMenuItems", () => {
  it("offers Rename then Delete for a file", () => {
    expect(treeMenuItems(file("/tmp/notes.md"))).toEqual([
      { id: "rename", label: "Rename" },
      { id: "delete", label: "Delete" },
    ]);
  });

  it("offers create actions, Rename, Delete and console for a folder", () => {
    expect(treeMenuItems(dir("/tmp")).map((i) => i.id)).toEqual([
      "new-file",
      "new-folder",
      "rename",
      "delete",
      "open-console",
    ]);
  });

  it("omits Rename for a top-level root", () => {
    expect(treeMenuItems(dir("/")).map((i) => i.id)).toEqual([
      "new-file",
      "new-folder",
      "open-console",
    ]);
    expect(treeMenuItems(dir("C:\\")).map((i) => i.id)).toEqual([
      "new-file",
      "new-folder",
      "open-console",
    ]);
  });
});
