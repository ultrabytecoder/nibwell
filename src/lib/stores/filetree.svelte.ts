import { fsRoots, homeDir, listDir, onFsChanged, unwatchDir, watchDir } from "$lib/ipc/commands";
import type { FsEvent, TreeNode } from "$lib/ipc/types";
import { includesPath } from "$lib/utils/paths";

export interface FlatItem {
  node: TreeNode;
  depth: number;
}

/**
 * The directory containing `path` (last separator stripped). `""` for
 * top-level roots (`/`, `C:\`); `/home/me` → `/home`; `C:\Users\me` → `C:\Users`.
 */
export function parentDir(path: string): string {
  const p = path.replace(/[\\/]+$/, "");
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : i === 0 ? "/" : "";
}

/**
 * The ancestor chain of an absolute path, from the top-level root down to the
 * path itself. E.g. `/home/me` → `["/", "/home", "/home/me"]`;
 * `C:\Users\me` → `["C:\\", "C:\\Users", "C:\\Users\\me"]`.
 */
export function ancestorChain(path: string): string[] {
  if (/^[A-Za-z]:[\\/]/.test(path)) {
    const drive = path.slice(0, 3); // "C:\" (trailing separator)
    const rest = path.slice(3).split(/[\\/]/).filter(Boolean);
    const chain = [drive];
    let acc = drive;
    for (const seg of rest) {
      if (!acc.endsWith("\\")) acc += "\\";
      acc += seg;
      chain.push(acc);
    }
    return chain;
  }
  const parts = path.split("/").filter(Boolean);
  const chain = ["/"];
  let acc = "";
  for (const seg of parts) {
    acc += "/" + seg;
    chain.push(acc);
  }
  return chain;
}

/** Last non-empty path segment (a display name for a synthesized node). */
function baseName(path: string): string {
  const segs = path.split(/[\\/]/).filter(Boolean);
  return segs.length ? segs[segs.length - 1] : path;
}

/**
 * Full-filesystem tree state. Directories are enumerated lazily on expand;
 * expanded directories are watched, and FS events refresh the affected
 * parent's children.
 */
export class FileTreeStore {
  /** Top-level roots (e.g. "/" or Windows drive letters). */
  roots = $state<TreeNode[]>([]);
  /** dir path -> loaded children.
   *  NOTE: plain record, NOT `$state(new Map())` — Svelte 5 does not proxy
   *  Map/Set, so collection mutations (.set/.add) would be invisible to the
   *  reactive system and the tree would not re-render on expand. */
  children = $state<Record<string, TreeNode[]>>({});
  /** dir paths currently expanded (path -> true). Same reason as `children`. */
  expanded = $state<Record<string, true>>({});
  /** File currently selected (opened), if any. */
  selected = $state<string | null>(null);
  /** One-shot scroll target for the tree view (set by `revealInTree`, cleared
   *  by FileTree once it has scrolled the row into view). */
  scrollToPath = $state<string | null>(null);
  /** Case-insensitive name filter (applied to visible rows). */
  filter = $state("");
  /** Include dotfiles in enumeration (settings: showHiddenFiles). */
  showHidden = false;
  /** Path -> pending load (dedupes concurrent loads). */
  private loading = new Set<string>();

  /** Load filesystem roots. */
  async loadRoots(): Promise<void> {
    const paths = await fsRoots();
    this.roots = paths.map((p) => ({
      path: p,
      name: p.endsWith("/") || p.endsWith("\\") ? p : p + "/",
      isDir: true,
      children: null,
    }));
  }

  /**
   * Expand the current user's home folder (and its ancestors, so it is
   * reachable in the tree) — the default landing view on startup. A no-op
   * when the platform cannot determine the home directory.
   */
  async openHome(): Promise<void> {
    const home = await homeDir();
    if (!home) return;
    for (const p of ancestorChain(home)) {
      await this.toggle({ path: p, name: baseName(p), isDir: true, children: null });
    }
  }

  /** Flatten the tree to visible rows (expanded dirs only, filter applied). */
  visible(): FlatItem[] {
    const q = this.filter.trim().toLowerCase();
    const kept = q ? this.computeKept() : null;
    const out: FlatItem[] = [];
    const walk = (nodes: TreeNode[], depth: number): void => {
      for (const node of nodes) {
        if (kept && !kept.has(node.path)) continue;
        out.push({ node, depth });
        if (node.isDir && this.expanded[node.path]) {
          const kids = this.children[node.path];
          if (kids) walk(kids, depth + 1);
        }
      }
    };
    walk(this.roots, 0);
    return out;
  }

  /** Paths to keep when filtering: a match, or a dir containing a matching child. */
  private computeKept(): Set<string> {
    const q = this.filter.trim().toLowerCase();
    const kept = new Set<string>();
    const walk = (nodes: TreeNode[]): void => {
      for (const node of nodes) {
        let descendantMatches = false;
        if (node.isDir) {
          const kids = this.children[node.path];
          if (kids) {
            walk(kids);
            descendantMatches = kids.some((k) => kept.has(k.path));
          }
        }
        if (node.name.toLowerCase().includes(q) || descendantMatches) {
          kept.add(node.path);
        }
      }
    };
    walk(this.roots);
    return kept;
  }

  /** Expand or collapse a directory (lazy-loads children, starts/stops watch). */
  async toggle(node: TreeNode): Promise<void> {
    if (!node.isDir) {
      this.selected = node.path;
      return;
    }
    if (this.expanded[node.path]) {
      delete this.expanded[node.path];
      void unwatchDir(node.path);
      return;
    }
    await this.expandDir(node.path);
  }

  /**
   * Expand a directory, idempotently: a no-op when already expanded. Lazy-loads
   * children on first expand and starts watching. Unlike `toggle`, it never
   * collapses, so it is safe to call across an ancestor chain (see
   * `revealInTree`).
   */
  private async expandDir(dir: string): Promise<void> {
    if (this.expanded[dir]) return;
    if (dir in this.children || this.loading.has(dir)) {
      this.expanded[dir] = true;
      return;
    }
    this.loading.add(dir);
    try {
      const kids = await listDir(dir, this.showHidden);
      this.children[dir] = kids;
      this.expanded[dir] = true;
      void watchDir(dir);
    } catch (e) {
      console.error("listDir failed", dir, e);
    } finally {
      this.loading.delete(dir);
    }
  }

  /** Re-enumerate a loaded directory and replace its children. */
  async reloadDir(dir: string): Promise<void> {
    if (!(dir in this.children)) return;
    try {
      const kids = await listDir(dir, this.showHidden);
      this.children[dir] = kids;
    } catch (e) {
      console.error("reloadDir failed", dir, e);
    }
  }

  /**
   * Expand `dir` (if collapsed) and refresh its children. Used after
   * creating a file inside it so the new entry is visible: a collapsed
   * folder may have no loaded children (reloadDir would be a no-op), and a
   * previously loaded one may be stale.
   */
  async ensureExpanded(dir: string): Promise<void> {
    await this.expandDir(dir);
    await this.reloadDir(dir);
  }

  /**
   * Move a directory's cached state to its new path after a rename: the
   * contents are unchanged, so the cached children carry over with their
   * paths rewritten (only the folder's own segment changed), and the
   * expansion + watch move to the new path. Leaves nothing dangling under
   * the old path.
   */
  moveDirState(oldPath: string, newPath: string): void {
    if (this.expanded[oldPath]) {
      delete this.expanded[oldPath];
      this.expanded[newPath] = true;
      void unwatchDir(oldPath);
      void watchDir(newPath);
    }
    const kids = this.children[oldPath];
    if (kids) {
      this.children[newPath] = kids.map((k) =>
        k.path.startsWith(oldPath) ? { ...k, path: newPath + k.path.slice(oldPath.length) } : k,
      );
      delete this.children[oldPath];
    }
  }

  /**
   * Drop every cached state (expansion, children, watch) for a deleted
   * directory and its loaded descendants. Callers refresh the containing
   * folder (`reloadDir`) and delete on disk separately.
   */
  removeDirState(dir: string): void {
    const paths = new Set([...Object.keys(this.children), ...Object.keys(this.expanded)]);
    for (const p of paths) {
      if (!includesPath(dir, p)) continue;
      delete this.children[p];
      if (this.expanded[p]) {
        delete this.expanded[p];
        void unwatchDir(p);
      }
    }
  }

  /**
   * Reveal the folder containing `path` in the tree ("Find folder"): expand
   * every collapsed ancestor idempotently so the path is reachable, refresh the
   * containing folder so the file is present even if its children were stale,
   * and mark the file selected (highlighted) with `scrollToPath` set so the
   * tree view scrolls it into view.
   */
  async revealInTree(path: string): Promise<void> {
    const dir = parentDir(path);
    for (const p of ancestorChain(dir)) {
      await this.expandDir(p);
    }
    await this.reloadDir(dir);
    this.selected = path;
    this.scrollToPath = path;
  }

  /** Refresh roots and all loaded directories. */
  async refresh(): Promise<void> {
    await this.loadRoots();
    await Promise.all(Object.keys(this.children).map((d) => this.reloadDir(d)));
  }

  /**
   * Apply debounced FS events: refresh the parent directory of each
   * affected path (only if that directory's children are loaded).
   */
  async applyFsEvents(events: FsEvent[]): Promise<void> {
    const parents = new Set<string>();
    for (const ev of events) {
      parents.add(parentDir(ev.path));
      if (ev.oldPath) parents.add(parentDir(ev.oldPath));
    }
    await Promise.all([...parents].map((p) => this.reloadDir(p)));
  }

  /** Subscribe to FS events; returns an unsubscribe function. */
  async startListening(): Promise<() => void> {
    const unlisten = await onFsChanged((events) => void this.applyFsEvents(events));
    return () => {
      void unlisten();
    };
  }
}
