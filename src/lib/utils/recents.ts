/** Pure LRU helpers for the recent-files list (testable without IPC). */

export interface RecentEntry {
  path: string;
  name: string;
  lastOpened: string; // ISO 8601
}

export const RECENTS_LIMIT = 20;

/**
 * Add an entry to a recent list: dedupe by path (moving to front,
 * refreshing lastOpened), trim to the limit.
 */
export function addRecent(list: RecentEntry[], entry: RecentEntry): RecentEntry[] {
  const rest = list.filter((e) => e.path !== entry.path);
  return [entry, ...rest].slice(0, RECENTS_LIMIT);
}

/** Drop an entry (e.g. after the file is deleted). */
export function removeRecent(list: RecentEntry[], path: string): RecentEntry[] {
  return list.filter((e) => e.path !== path);
}
