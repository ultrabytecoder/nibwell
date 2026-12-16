import { describe, expect, it } from "vitest";
import { docDirOf, hasExtension, includesPath, joinPath, isValidFileName, remapPath } from "$lib/utils/paths";

describe("docDirOf", () => {
  it("returns the containing directory for a normal path", () => {
    expect(docDirOf("/home/me/notes/a.md")).toBe("/home/me/notes");
  });

  it("returns the directory for a windows path", () => {
    expect(docDirOf("C:\\Users\\me\\a.md")).toBe("C:\\Users\\me");
  });

  it("returns the posix root for a root-level file", () => {
    expect(docDirOf("/foo.md")).toBe("/");
  });

  it("returns the drive root for a windows root-level file", () => {
    expect(docDirOf("C:\\foo.md")).toBe("C:\\");
  });

  it("returns the drive root for a forward-slash windows path", () => {
    expect(docDirOf("C:/foo.md")).toBe("C:/");
  });

  it("returns null for a bare filename", () => {
    expect(docDirOf("b.md")).toBeNull();
  });
});

describe("joinPath", () => {
  it("joins a posix dir and name", () => {
    expect(joinPath("/home/me", "a.md")).toBe("/home/me/a.md");
  });

  it("does not double a trailing slash", () => {
    expect(joinPath("/home/me/", "a.md")).toBe("/home/me/a.md");
  });

  it("joins a windows dir with backslashes", () => {
    expect(joinPath("C:\\Users\\me", "a.md")).toBe("C:\\Users\\me\\a.md");
  });

  it("keeps the backslash after a trailing backslash", () => {
    expect(joinPath("C:\\Users\\me\\", "a.md")).toBe("C:\\Users\\me\\a.md");
  });

  it("handles the posix root", () => {
    expect(joinPath("/", "a.md")).toBe("/a.md");
  });

  it("handles a windows drive root", () => {
    expect(joinPath("C:\\", "a.md")).toBe("C:\\a.md");
  });

  it("adds a backslash to a bare drive letter", () => {
    expect(joinPath("C:", "a.md")).toBe("C:\\a.md");
  });
});

describe("hasExtension", () => {
  it("true for a normal extension", () => {
    expect(hasExtension("notes.txt")).toBe(true);
  });

  it("true for an uppercase extension", () => {
    expect(hasExtension("NOTES.TXT")).toBe(true);
  });

  it("false when there is no dot", () => {
    expect(hasExtension("notes")).toBe(false);
  });

  it("false for a leading dot (dotfile)", () => {
    expect(hasExtension(".env")).toBe(false);
  });

  it("true for a dot after the first character", () => {
    expect(hasExtension(".env.txt")).toBe(true);
  });

  it("looks at the last segment only", () => {
    expect(hasExtension("/home/notes.md")).toBe(true);
    expect(hasExtension("C:\\Users\\notes.md")).toBe(true);
    expect(hasExtension("/home/notes")).toBe(false);
  });
});

describe("isValidFileName", () => {
  it("accepts a plain name", () => {
    expect(isValidFileName("a.md")).toBe(true);
  });

  it("accepts unicode and spaces", () => {
    expect(isValidFileName("my notes (v2).md")).toBe(true);
  });

  it("rejects the empty string", () => {
    expect(isValidFileName("")).toBe(false);
  });

  it("rejects separators", () => {
    expect(isValidFileName("a/b")).toBe(false);
    expect(isValidFileName("a\\b")).toBe(false);
  });

  it("rejects the dot segments", () => {
    expect(isValidFileName(".")).toBe(false);
    expect(isValidFileName("..")).toBe(false);
  });

  it("rejects NUL bytes", () => {
    expect(isValidFileName("a\0b")).toBe(false);
  });
});

describe("remapPath", () => {
  it("re-keys the renamed node itself", () => {
    expect(remapPath("/home/a.md", "/home/a.md", "/home/b.md")).toBe("/home/b.md");
  });

  it("re-keys a path underneath a renamed directory", () => {
    expect(remapPath("/home/proj/src/x.ts", "/home/proj", "/home/proj2")).toBe(
      "/home/proj2/src/x.ts",
    );
  });

  it("does not touch siblings that merely share the name prefix", () => {
    expect(remapPath("/home/proj2/x.ts", "/home/proj", "/home/proj3")).toBe("/home/proj2/x.ts");
  });

  it("does not touch unrelated paths", () => {
    expect(remapPath("/other/a.md", "/home/a.md", "/home/b.md")).toBe("/other/a.md");
  });

  it("handles windows separators", () => {
    expect(remapPath("C:\\docs\\a.md", "C:\\docs", "C:\\docs2")).toBe("C:\\docs2\\a.md");
    expect(remapPath("C:\\docs2\\a.md", "C:\\docs", "C:\\docsX")).toBe("C:\\docs2\\a.md");
  });

  it("an empty path is returned unchanged", () => {
    expect(remapPath("", "/home/a.md", "/home/b.md")).toBe("");
  });
});

describe("includesPath", () => {
  it("is true for the path itself", () => {
    expect(includesPath("/docs", "/docs")).toBe(true);
  });

  it("is true for a posix descendant", () => {
    expect(includesPath("/docs", "/docs/a/notes.md")).toBe(true);
  });

  it("is true for a windows descendant", () => {
    expect(includesPath("C:\\docs", "C:\\docs\\a.md")).toBe(true);
  });

  it("is false for a sibling sharing the name prefix", () => {
    expect(includesPath("/docs", "/docs2/x.md")).toBe(false);
    expect(includesPath("C:\\docs", "C:\\docs2\\x.md")).toBe(false);
  });

  it("treats the posix root as containing every absolute path", () => {
    expect(includesPath("/", "/home")).toBe(true);
    expect(includesPath("/", "/")).toBe(true);
  });

  it("treats a drive root (trailing separator) as containing its paths", () => {
    expect(includesPath("C:\\", "C:\\Users")).toBe(true);
  });

  it("ignores a trailing separator on the root argument", () => {
    expect(includesPath("/docs/", "/docs/a.md")).toBe(true);
    expect(includesPath("/docs/", "/docs2/a.md")).toBe(false);
  });

  it("is false for unrelated paths", () => {
    expect(includesPath("/docs", "/etc/passwd")).toBe(false);
  });
});
