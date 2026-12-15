import { TextSelection } from "@tiptap/pm/state";
import { afterEach, describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";

import { createExtensions } from "$lib/tiptap/editor";
import {
  buildSearchRegex,
  findMatches,
  getSearchState,
  makeReplaceAllTr,
  makeReplaceTr,
  moveActive,
  normalizeReplacement,
  replaceAll,
  replaceCurrent,
  searchKey,
  setSearch,
  type SearchOptions,
} from "$lib/utils/search";
import { getMarkdown } from "$lib/tiptap/serialize";

function makeEditor(md: string, _withPlugin = false): Editor {
  // The search plugin is part of createExtensions().
  return new Editor({
    extensions: createExtensions(),
    content: md,
  });
}

function opts(over: Partial<SearchOptions> = {}): SearchOptions {
  return { query: "", caseSensitive: false, regex: false, wholeWord: false, ...over };
}

function matchesOf(e: Editor, over: Partial<SearchOptions>): { from: number; to: number }[] {
  return findMatches(e.state.doc, opts(over)).map(({ from, to }) => ({ from, to }));
}

function docText(e: Editor): string {
  return e.state.doc.textContent;
}

describe("buildSearchRegex", () => {
  it("returns null for an empty query", () => {
    expect(buildSearchRegex(opts({ query: "" }))).toBeNull();
  });

  it("escapes regex metacharacters in literal mode", () => {
    const re = buildSearchRegex(opts({ query: "a.b" }))!;
    expect(re.test("a.b")).toBe(true);
    expect(re.test("axb")).toBe(false);
  });

  it("respects case sensitivity", () => {
    expect(buildSearchRegex(opts({ query: "abc" }))!.test("ABC")).toBe(true);
    expect(buildSearchRegex(opts({ query: "abc", caseSensitive: true }))!.test("ABC")).toBe(false);
  });

  it("wraps whole-word matches", () => {
    const re = buildSearchRegex(opts({ query: "the", wholeWord: true }))!;
    expect(re.test("the theme")).toBe(true);
    expect("them the".search(re)).toBe(5); // "the" as a word (not "them")
    const re2 = buildSearchRegex(opts({ query: "he", wholeWord: true }))!;
    expect(re2.test("the")).toBe(false);
  });

  it("returns null for an invalid user regex (no throw)", () => {
    expect(buildSearchRegex(opts({ query: "[", regex: true }))).toBeNull();
  });
});

describe("findMatches (pure core)", () => {
  it("finds case-insensitive matches by default", () => {
    const e = makeEditor("The quick brown fox");
    // First text char sits at position 1 (the doc's first block opens at 0).
    expect(matchesOf(e, { query: "the" })).toEqual([{ from: 1, to: 4 }]);
    e.destroy();
  });

  it("honors case sensitivity", () => {
    const e = makeEditor("The the THE");
    expect(matchesOf(e, { query: "the" })).toHaveLength(3);
    // "the" is at relative 4..7 in the text node that starts at 1.
    expect(matchesOf(e, { query: "the", caseSensitive: true })).toEqual([{ from: 5, to: 8 }]);
    e.destroy();
  });

  it("finds all occurrences in order", () => {
    const e = makeEditor("a a a");
    expect(matchesOf(e, { query: "a" })).toEqual([
      { from: 1, to: 2 },
      { from: 3, to: 4 },
      { from: 5, to: 6 },
    ]);
    e.destroy();
  });

  it("supports regex mode", () => {
    const e = makeEditor("text test");
    expect(matchesOf(e, { query: "te(st|xt)", regex: true })).toEqual([
      { from: 1, to: 5 },
      { from: 6, to: 10 },
    ]);
    e.destroy();
  });

  it("returns [] for an invalid regex", () => {
    const e = makeEditor("anything");
    expect(matchesOf(e, { query: "[", regex: true })).toEqual([]);
    e.destroy();
  });

  it("supports whole-word for literals", () => {
    const e = makeEditor("the theme");
    expect(matchesOf(e, { query: "the", wholeWord: true })).toEqual([{ from: 1, to: 4 }]);
    e.destroy();
  });

  it("returns [] for an empty query", () => {
    const e = makeEditor("anything at all");
    expect(matchesOf(e, {})).toEqual([]);
    e.destroy();
  });

  it("does not match across node/mark boundaries (documented limitation)", () => {
    const e = makeEditor("The **quick** fox");
    // "quick" is split into a separate text node by the strong mark.
    expect(matchesOf(e, { query: "quick" })).toHaveLength(1);
    // A term that would span the boundary is not found.
    expect(matchesOf(e, { query: "e q" })).toEqual([]);
    e.destroy();
  });

  it("carries the containing node's marks for replace", () => {
    const e = makeEditor("The **quick** fox");
    const m = findMatches(e.state.doc, opts({ query: "quick" }))[0];
    expect(m.marks.some((mk) => mk.type.name === "bold")).toBe(true);
    e.destroy();
  });

  it("survives zero-width regex matches without looping", () => {
    const e = makeEditor("bb");
    const m = matchesOf(e, { query: "a*", regex: true });
    expect(m.length).toBeGreaterThan(0);
    e.destroy();
  });
});

describe("replacement", () => {
  it("flattens newlines in replacement text", () => {
    expect(normalizeReplacement("x\ny\r\nz")).toBe("x y z");
  });

  it("replaces a single match preserving marks", () => {
    const e = makeEditor("The **quick** fox");
    const m = findMatches(e.state.doc, opts({ query: "quick" }))[0];
    const tr = makeReplaceTr(e.state, m, "slow");
    const next = e.state.apply(tr);
    expect(next.doc.textContent).toBe("The slow fox");
    // The replacement kept the bold mark.
    let marked = false;
    next.doc.descendants((n) => {
      if (n.isText && n.text === "slow" && n.marks.some((mk) => mk.type.name === "bold")) {
        marked = true;
      }
      return true;
    });
    expect(marked).toBe(true);
    e.destroy();
  });

  it("an empty replacement deletes the match", () => {
    const e = makeEditor("a b");
    const m = findMatches(e.state.doc, opts({ query: "a" }))[0];
    const tr = makeReplaceTr(e.state, m, "");
    expect(e.state.apply(tr).doc.textContent).toBe(" b");
    e.destroy();
  });

  it("replaces all matches when the replacement changes length", () => {
    const e = makeEditor("a a a");
    const matches = findMatches(e.state.doc, opts({ query: "a" }));
    expect(matches).toHaveLength(3);
    const tr = makeReplaceAllTr(e.state, matches, "bb");
    expect(e.state.apply(tr).doc.textContent).toBe("bb bb bb");
    e.destroy();
  });
});

describe("searchPlugin (editor integration)", () => {
  let e: Editor | null = null;

  afterEach(() => {
    e?.destroy();
    e = null;
  });

  it("decorates matches and tracks the active one", () => {
    e = makeEditor("foo bar foo", true);
    setSearch(e, { query: "foo" });
    const s = getSearchState(e);
    expect(s.matches).toHaveLength(2);
    expect(s.active).toBe(0);

    // Decorations are present in the state.
    const deco = searchKey.getState(e.view.state)!;
    expect(deco.matches).toHaveLength(2);
    e.destroy();
    e = null;
  });

  it("moveActive wraps around and updates the active decoration", () => {
    e = makeEditor("x x x", true);
    setSearch(e, { query: "x" });
    moveActive(e, 1);
    expect(getSearchState(e).active).toBe(1);
    moveActive(e, 1);
    expect(getSearchState(e).active).toBe(2);
    moveActive(e, 1); // wraps to 0
    expect(getSearchState(e).active).toBe(0);
    moveActive(e, -1); // wraps to 2
    expect(getSearchState(e).active).toBe(2);
  });

  it("no-op when there are no matches", () => {
    e = makeEditor("hello", true);
    setSearch(e, { query: "zzz" });
    expect(getSearchState(e).active).toBe(-1);
    moveActive(e, 1);
    expect(getSearchState(e).active).toBe(-1);
    replaceCurrent(e, "x");
    expect(docText(e)).toBe("hello");
  });

  it("replaceCurrent replaces the active match and advances", () => {
    e = makeEditor("a b a b", true);
    setSearch(e, { query: "a" });
    expect(getSearchState(e).matches).toHaveLength(2);
    replaceCurrent(e, "c");
    const s = getSearchState(e);
    expect(docText(e)).toBe("c b a b");
    expect(s.matches).toHaveLength(1);
    expect(s.active).toBe(0); // points at the remaining match
    replaceCurrent(e, "d");
    expect(docText(e)).toBe("c b d b");
    expect(getSearchState(e).matches).toHaveLength(0);
  });

  it("replaceAll replaces every match", () => {
    e = makeEditor("a a a", true);
    setSearch(e, { query: "a" });
    replaceAll(e, "bb");
    expect(docText(e)).toBe("bb bb bb");
    expect(getSearchState(e).matches).toHaveLength(0);
  });

  it("recomputes matches when the document changes with an active query", () => {
    e = makeEditor("foo", true);
    setSearch(e, { query: "foo" });
    expect(getSearchState(e).matches).toHaveLength(1);
    // Type "foo" at the end via a direct transaction (doc change, no meta).
    e.view.dispatch(
      e.view.state.tr.setSelection(TextSelection.atEnd(e.view.state.doc)).insertText("foo"),
    );
    expect(docText(e)).toBe("foofoo");
    expect(getSearchState(e).matches).toHaveLength(2);
  });

  it("keeps the markdown stable around search operations", () => {
    e = makeEditor("# Title\n\nfoo bar foo", true);
    setSearch(e, { query: "foo" });
    replaceAll(e, "qux");
    expect(getMarkdown(e)).toContain("qux bar qux");
    e.destroy();
    e = null;
  });
});
