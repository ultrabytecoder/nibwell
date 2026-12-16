import type { ContextMenuItem } from "$lib/components/Common/ContextMenu.svelte";
import { parentDir } from "$lib/stores/filetree.svelte";
import type { TreeNode } from "$lib/ipc/types";

/**
 * The core (non-plugin) context-menu items for a tree node, in display
 * order. Files offer Rename and Delete; folders keep the create actions and
 * gain Rename and Delete unless they are a top-level root (`/`, `C:\` — no
 * parent to rename into or delete). Plugin items are filtered and appended by
 * the caller.
 */
export function treeMenuItems(node: TreeNode): ContextMenuItem[] {
  const rename: ContextMenuItem = { id: "rename", label: "Rename" };
  const del: ContextMenuItem = { id: "delete", label: "Delete" };
  if (node.isDir) {
    const items: ContextMenuItem[] = [
      { id: "new-file", label: "New File…" },
      { id: "new-folder", label: "New Folder…" },
    ];
    if (parentDir(node.path) !== "") items.push(rename, del);
    items.push({ id: "open-console", label: "Open console" });
    return items;
  }
  return [rename, del];
}
