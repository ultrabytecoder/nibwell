import type { ContextMenuItem } from "$lib/components/Common/ContextMenu.svelte";
import { parentDir } from "$lib/stores/filetree.svelte";
import type { TreeNode } from "$lib/ipc/types";

/**
 * The core (non-plugin) context-menu items for a tree node, in display
 * order. Files offer Rename; folders keep the create actions and gain
 * Rename unless they are a top-level root (`/`, `C:\` — no parent to
 * rename into). Plugin items are filtered and appended by the caller.
 */
export function treeMenuItems(node: TreeNode): ContextMenuItem[] {
  const rename: ContextMenuItem = { id: "rename", label: "Rename" };
  if (node.isDir) {
    const items: ContextMenuItem[] = [
      { id: "new-file", label: "New File…" },
      { id: "new-folder", label: "New Folder…" },
    ];
    if (parentDir(node.path) !== "") items.push(rename);
    items.push({ id: "open-console", label: "Open console" });
    return items;
  }
  return [rename];
}
