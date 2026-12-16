import { Store } from "@tauri-apps/plugin-store";

import type { RecentEntry } from "$lib/utils/recents";
import { addRecent, removeRecent, removeRecentUnder } from "$lib/utils/recents";
import { remapPath } from "$lib/utils/paths";

const STORE_FILE = "app-store.json";
const KEY = "recentFiles";

export class RecentsStore {
  entries = $state<RecentEntry[]>([]);
  private store = $state<Store | null>(null);
  private loaded = $state(false);

  private async ensureStore(): Promise<Store | null> {
    if (this.store) return this.store;
    try {
      this.store = await Store.load(STORE_FILE, { autoSave: true });
    } catch (e) {
      console.error("recents: store unavailable", e);
    }
    return this.store;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const s = await this.ensureStore();
    if (!s) return;
    const raw = await s.get<RecentEntry[]>(KEY);
    if (Array.isArray(raw)) this.entries = raw;
  }

  async add(path: string, name?: string): Promise<void> {
    const entry: RecentEntry = {
      path,
      name: name ?? path.replace(/.*[\\/]/, ""),
      lastOpened: new Date().toISOString(),
    };
    this.entries = addRecent(this.entries, entry);
    const s = await this.ensureStore();
    if (s) await s.set(KEY, this.entries);
  }

  async remove(path: string): Promise<void> {
    this.entries = removeRecent(this.entries, path);
    const s = await this.ensureStore();
    if (s) await s.set(KEY, this.entries);
  }

  /** Drop entries for a deleted path: the path itself and, for a directory,
   *  everything recorded underneath it. No-op (and no persist) when nothing
   *  matches. */
  async removeUnder(dir: string): Promise<void> {
    const kept = removeRecentUnder(this.entries, dir);
    if (kept.length === this.entries.length) return;
    this.entries = kept;
    const s = await this.ensureStore();
    if (s) await s.set(KEY, this.entries);
  }

  /** Re-key entries after a successful rename: the renamed node itself and,
   *  for a directory rename, everything recorded underneath it. No-op (and
   *  no persist) when nothing matches. */
  async renamePath(oldPath: string, newPath: string): Promise<void> {
    if (!this.entries.some((e) => remapPath(e.path, oldPath, newPath) !== e.path)) return;
    this.entries = this.entries.map((e) => {
      const p = remapPath(e.path, oldPath, newPath);
      return p === e.path ? e : { ...e, path: p, name: p.replace(/.*[\\/]/, "") };
    });
    const s = await this.ensureStore();
    if (s) await s.set(KEY, this.entries);
  }
}
