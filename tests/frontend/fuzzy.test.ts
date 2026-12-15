import { describe, expect, it } from "vitest";
import { fuzzyFilter, fuzzyScore } from "$lib/utils/fuzzy";

describe("fuzzyScore", () => {
  it("returns null when the query is not a subsequence", () => {
    expect(fuzzyScore("xyz", "Command Palette")).toBeNull();
    expect(fuzzyScore("zz", "a")).toBeNull();
  });

  it("matches case-insensitively", () => {
    expect(fuzzyScore("CMD", "command palette")).not.toBe(null);
    expect(fuzzyScore("cmd", "Command Palette")).not.toBe(null);
  });

  it("gives an exact prefix a higher score than a spread subsequence", () => {
    // "com" = prefix of "command"; "cmd" = subsequence with gaps.
    expect(fuzzyScore("com", "Command")!).toBeGreaterThan(fuzzyScore("cmd", "Command")!);
  });

  it("prefers word-boundary matches over mid-word matches", () => {
    expect(fuzzyScore("np", "New Project")!).toBeGreaterThan(fuzzyScore("np", "Nonprofit")!);
  });

  it("returns a neutral score for an empty query", () => {
    expect(fuzzyScore("", "anything")).toBe(100);
    expect(fuzzyScore("   ", "anything")).toBe(100);
  });

  it("scores consecutive runs above gapped ones for the same start", () => {
    // "ne" consecutive at the start vs "nf" with a gap.
    expect(fuzzyScore("ne", "New")!).toBeGreaterThan(fuzzyScore("nf", "New Format")!);
  });
});

describe("fuzzyFilter", () => {
  const items = ["New Project", "Nonprofit", "New Project Format", "Zoom In"];

  it("ranks matches best-first and drops non-matches", () => {
    const hits = fuzzyFilter("np", items, (s) => s);
    expect(hits.map((h) => h.item)).toEqual(["New Project", "New Project Format", "Nonprofit"]);
    expect(hits.every((h) => h.score > 0)).toBe(true);
    // Strictly descending scores.
    for (let i = 1; i < hits.length; i++) {
      expect(hits[i - 1].score).toBeGreaterThan(hits[i].score);
    }
  });

  it("returns everything (in input order) for an empty query", () => {
    const hits = fuzzyFilter("", items, (s) => s);
    expect(hits.map((h) => h.item)).toEqual(items);
  });

  it("returns an empty list when nothing matches", () => {
    expect(fuzzyFilter("xyz", items, (s) => s)).toEqual([]);
  });

  it("works with arbitrary item types via labelOf", () => {
    const cmds = [
      { id: "save", label: "Save File" },
      { id: "find", label: "Find and Replace" },
    ];
    const hits = fuzzyFilter("fr", cmds, (c) => c.label);
    expect(hits.map((h) => h.item.id)).toEqual(["find"]);
  });
});
