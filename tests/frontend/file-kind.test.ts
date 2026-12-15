import { describe, expect, it } from "vitest";
import { classifyFile, isMarkdownPath } from "$lib/utils/file-kind";

describe("isMarkdownPath", () => {
  it("matches markdown extensions (case-insensitive)", () => {
    for (const p of ["a.md", "a.markdown", "a.mdown", "a.mkd", "/x/Y.MD"]) {
      expect(isMarkdownPath(p)).toBe(true);
    }
  });
  it("rejects non-markdown paths", () => {
    for (const p of ["a.txt", "a.sh", "a.md.bak", "Makefile", "a.mdx"]) {
      expect(isMarkdownPath(p)).toBe(false);
    }
  });
});

describe("classifyFile", () => {
  it("markdown path → markdown", () => {
    expect(classifyFile("readme.md")).toBe("markdown");
    expect(classifyFile("/home/me/notes.plan.mdown")).toBe("markdown");
  });
  it("text-like path → text", () => {
    expect(classifyFile("script.sh")).toBe("text");
    expect(classifyFile("notes.txt")).toBe("text");
  });
  it("no extension → text (optimistic)", () => {
    expect(classifyFile("Makefile")).toBe("text");
    expect(classifyFile("Dockerfile")).toBe("text");
  });
  it("binary-looking path → text (downgrade happens at read time)", () => {
    expect(classifyFile("photo.png")).toBe("text");
  });
});
