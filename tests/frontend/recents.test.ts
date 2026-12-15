import { describe, expect, it } from "vitest";
import { RECENTS_LIMIT, addRecent, removeRecent, type RecentEntry } from "$lib/utils/recents";

function entry(path: string, t = "2026-01-01T00:00:00.000Z"): RecentEntry {
  return { path, name: path.split("/").pop() ?? path, lastOpened: t };
}

describe("recents LRU", () => {
  it("adds to front", () => {
    const list = addRecent([entry("/a")], entry("/b", "t2"));
    expect(list.map((e) => e.path)).toEqual(["/b", "/a"]);
  });

  it("dedupes by path and refreshes timestamp", () => {
    const list = addRecent([entry("/a", "old"), entry("/b")], entry("/a", "new"));
    expect(list).toHaveLength(2);
    expect(list[0].path).toBe("/a");
    expect(list[0].lastOpened).toBe("new");
    expect(list[1].path).toBe("/b");
  });

  it("trims to the limit", () => {
    let list: RecentEntry[] = [];
    for (let i = 0; i < RECENTS_LIMIT + 5; i++) {
      list = addRecent(list, entry(`/f${i}`));
    }
    expect(list).toHaveLength(RECENTS_LIMIT);
    expect(list[0].path).toBe(`/f${RECENTS_LIMIT + 4}`);
    expect(list.some((e) => e.path === "/f0")).toBe(false);
  });

  it("removes an entry", () => {
    const list = removeRecent([entry("/a"), entry("/b")], "/a");
    expect(list.map((e) => e.path)).toEqual(["/b"]);
  });
});
