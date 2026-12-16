import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));

const setMock = vi.fn();
const getMock = vi.fn();
vi.mock("@tauri-apps/plugin-store", () => ({
  Store: {
    load: vi.fn(async () => ({ get: getMock, set: setMock })),
  },
}));

import { invoke } from "@tauri-apps/api/core";
import { save as dialogSave } from "@tauri-apps/plugin-dialog";
import type { Node as PmNode } from "@tiptap/pm/model";
import { Editor } from "@tiptap/core";
import { createExtensions } from "$lib/tiptap/editor";
import { getMarkdown } from "$lib/tiptap/serialize";
import {
  CLOSED_TABS_LIMIT,
  denormalizeEol,
  normalizeEol,
  SessionStore,
} from "$lib/stores/session.svelte";

const mockedInvoke = vi.mocked(invoke);
const META = { size: 2, modified: "2026-01-01T00:00:00.000Z" };

/** path -> content on "disk". */
let disk: Record<string, string>;
let sessionData: { tabs: string[]; active: string | null } | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  disk = { "/a.md": "A-v1", "/b.md": "B-v1" };
  sessionData = null;
  setMock.mockReset();
  getMock.mockReset();
  getMock.mockImplementation(async (key: string) => (key === "session" ? sessionData : null));

  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    const a = args as Record<string, string>;
    switch (cmd) {
      case "read_file": {
        if (!(a.path in disk)) throw { kind: "NotFound", message: a.path };
        return { content: disk[a.path], encoding: "utf-8", metadata: META };
      }
      case "write_file":
        disk[a.path] = a.content;
        return META;
      default:
        return undefined;
    }
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SessionStore tabs", () => {
  it("opens a file as a tab and activates it", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    expect(s.tabs).toHaveLength(1);
    expect(s.activePath).toBe("/a.md");
    expect(s.active?.content).toBe("A-v1");
  });

  it("does not duplicate an already open file", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    await s.openFile("/a.md");
    expect(s.tabs).toHaveLength(1);
  });

  it("opening a different file replaces the single tab", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    expect(s.tabs).toHaveLength(1);
    expect(s.activePath).toBe("/a.md");

    // Opening a clean second file replaces the first (single-tab model).
    await s.openFile("/b.md");
    expect(s.tabs).toHaveLength(1);
    expect(s.activePath).toBe("/b.md");
    expect(s.active?.content).toBe("B-v1");
    expect(s.tabAt("/a.md")).toBeNull(); // replaced, not kept alongside
  });

  it("defers replacing a dirty tab until confirmed (force)", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.applyUpdate("A-edited"); // dirty
    expect(s.isDirty(s.active!)).toBe(true);

    // Without force the replace is deferred — the dirty tab stays open.
    await s.openFile("/b.md");
    expect(s.activePath).toBe("/a.md");
    expect(s.isDirty(s.active!)).toBe(true);

    // With force it replaces, discarding the unsaved edits.
    await s.openFile("/b.md", { force: true });
    expect(s.activePath).toBe("/b.md");
    expect(s.active?.content).toBe("B-v1");
    expect(s.tabAt("/a.md")).toBeNull();
  });

  it("closeTab returns dirty for unsaved tabs and keeps them", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.applyUpdate("A-edited");
    expect(s.closeTab("/a.md")).toBe("dirty");
    expect(s.tabs).toHaveLength(1);

    s.discardTab("/a.md");
    expect(s.tabs).toHaveLength(0);
    expect(s.activePath).toBeNull();
  });

  it("closing the single tab empties the session", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    await s.openFile("/b.md"); // replaces /a.md (single-tab)
    s.discardTab("/b.md");
    expect(s.tabs).toHaveLength(0);
    expect(s.activePath).toBeNull();
  });

  it("missing file becomes an error tab", async () => {
    const s = new SessionStore();
    await s.openFile("/missing.md");
    expect(s.tabs).toHaveLength(1);
    expect(s.active?.error).toContain("not found");
  });

  it("non-markdown file opens as an editable text tab", async () => {
    disk["/script.sh"] = "echo hi";
    const s = new SessionStore();
    await s.openFile("/script.sh");
    expect(s.active?.kind).toBe("text");
    expect(s.active?.content).toBe("echo hi");
    expect(s.active?.error).toBeNull();
  });

  it("binary file (NotText) is downgraded to unsupported", async () => {
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      const a = args as Record<string, string>;
      if (cmd === "read_file" && a.path === "/img.png") {
        throw { kind: "NotText", message: "binary" };
      }
      return undefined;
    });
    const s = new SessionStore();
    await s.openFile("/img.png");
    expect(s.active?.kind).toBe("unsupported");
    expect(s.active?.error).toBeNull();
  });

  it("non-UTF-8 file (Encoding) is downgraded to unsupported", async () => {
    mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
      const a = args as Record<string, string>;
      if (cmd === "read_file" && a.path === "/latin1.txt") {
        throw { kind: "Encoding", message: "not utf-8" };
      }
      return undefined;
    });
    const s = new SessionStore();
    await s.openFile("/latin1.txt");
    expect(s.active?.kind).toBe("unsupported");
  });

  it("normalizes CRLF to LF on load and restores it on save", async () => {
    disk["/win.txt"] = "line1\r\nline2\r\n";
    const s = new SessionStore();
    await s.openFile("/win.txt");
    expect(s.active?.kind).toBe("text");
    expect(s.active?.eol).toBe("crlf");
    // Internal representation is LF.
    expect(s.active?.content).toBe("line1\nline2\n");

    s.applyUpdate("line1\nline2\nline3\n");
    await s.save();
    // Written back with CRLF.
    expect(disk["/win.txt"]).toBe("line1\r\nline2\r\nline3\r\n");
    expect(s.isDirty(s.active!)).toBe(false);
  });

  it("LF files are written back as LF (no false CRLF)", async () => {
    disk["/unix.txt"] = "a\nb\n";
    const s = new SessionStore();
    await s.openFile("/unix.txt");
    expect(s.active?.eol).toBe("lf");
    s.applyUpdate("a\nb\nc\n");
    await s.save();
    expect(disk["/unix.txt"]).toBe("a\nb\nc\n");
  });
});

describe("SessionStore autosave & conflicts", () => {
  it("autosaves 1500ms after the last edit, once", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.applyUpdate("A-v2");

    vi.advanceTimersByTime(1499);
    expect(disk["/a.md"]).toBe("A-v1");
    vi.advanceTimersByTime(1);
    await vi.waitFor(() => expect(s.active?.saveState).toBe("saved"));
    expect(disk["/a.md"]).toBe("A-v2");
    expect(s.activeDirty).toBe(false);
    // Only one write for this single edit.
    const writes = mockedInvoke.mock.calls.filter((c) => c[0] === "write_file");
    expect(writes).toHaveLength(1);
  });

  it("coalesces rapid edits into a single autosave", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.applyUpdate("1");
    vi.advanceTimersByTime(500);
    s.applyUpdate("12");
    vi.advanceTimersByTime(500);
    s.applyUpdate("123");
    vi.advanceTimersByTime(1500);
    await vi.waitFor(() => expect(disk["/a.md"]).toBe("123"));
    const writes = mockedInvoke.mock.calls.filter((c) => c[0] === "write_file");
    expect(writes).toHaveLength(1);
  });

  it("clean file + external change → silent reload (rev bumped)", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    const rev = s.active!.rev;

    disk["/a.md"] = "A-disk2";
    await s.handleExternalChange([{ path: "/a.md", kind: "modified" }]);
    expect(s.active?.conflict).toBe(false);
    expect(s.active?.content).toBe("A-disk2");
    expect(s.active?.rev).toBe(rev + 1);
  });

  it("dirty file + external change → conflict; keep-mine saves", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.applyUpdate("A-mine");

    disk["/a.md"] = "A-disk2";
    await s.handleExternalChange([{ path: "/a.md", kind: "modified" }]);
    expect(s.active?.conflict).toBe(true);

    s.resolveConflict(true);
    await vi.waitFor(() => expect(disk["/a.md"]).toBe("A-mine"));
    expect(s.active?.conflict).toBe(false);
  });

  it("dirty file + external change → conflict; use-disk reloads", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.applyUpdate("A-mine");

    disk["/a.md"] = "A-disk2";
    await s.handleExternalChange([{ path: "/a.md", kind: "modified" }]);
    expect(s.active?.conflict).toBe(true);

    const rev = s.active!.rev;
    s.resolveConflict(false);
    expect(s.active?.content).toBe("A-disk2");
    expect(s.isDirty(s.active!)).toBe(false);
    expect(s.active?.rev).toBe(rev + 1);
  });

  it("own save echoed by the watcher is ignored", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.applyUpdate("A-v2");
    await s.save();
    expect(disk["/a.md"]).toBe("A-v2");

    await s.handleExternalChange([{ path: "/a.md", kind: "modified" }]);
    expect(s.active?.conflict).toBe(false);
    expect(s.active?.content).toBe("A-v2");
  });

  it("external CRLF change is normalized before compare (no false conflict)", async () => {
    disk["/win.txt"] = "one\r\ntwo\r\n";
    const s = new SessionStore();
    await s.openFile("/win.txt");
    // tab.content is LF-normalized: "one\ntwo\n"
    // A tool rewrites the file with identical LF content but CRLF endings.
    disk["/win.txt"] = "one\ntwo\r\n";
    await s.handleExternalChange([{ path: "/win.txt", kind: "modified" }]);
    // After normalization the disk content equals the tab content → ignored.
    expect(s.active?.conflict).toBe(false);
    expect(s.active?.error).toBeNull();
  });

  it("removed/renamed external events surface as tab errors", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    await s.handleExternalChange([{ path: "/a.md", kind: "removed" }]);
    expect(s.active?.error).toContain("deleted");
  });

  it("saveAs re-keys the tab to the new path", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    vi.mocked(dialogSave).mockResolvedValueOnce("/c.md");
    s.applyUpdate("A-new");
    const ok = await s.saveAs();
    expect(ok).toBe(true);
    expect(s.activePath).toBe("/c.md");
    expect(disk["/c.md"]).toBe("A-new");
    expect(s.isDirty(s.active!)).toBe(false);
  });

  it("saveAs to a .txt path re-classifies the tab to text", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    expect(s.active?.kind).toBe("markdown");
    vi.mocked(dialogSave).mockResolvedValueOnce("/plain.txt");
    s.applyUpdate("A-new");
    const ok = await s.saveAs();
    expect(ok).toBe(true);
    expect(s.activePath).toBe("/plain.txt");
    expect(s.active?.kind).toBe("text");
    expect(s.active?.doc).toBeNull(); // ProseMirror cache dropped on kind change
  });

  it("saveAs to another .md path keeps the markdown kind and doc cache", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    const doc = "doc-a" as unknown as PmNode;
    s.commitActiveDoc(doc);
    vi.mocked(dialogSave).mockResolvedValueOnce("/c.md");
    const ok = await s.saveAs();
    expect(ok).toBe(true);
    expect(s.active?.kind).toBe("markdown");
    expect(s.active?.doc).toBe(doc); // unchanged
  });
});

describe("SessionStore renamePath (tree rename)", () => {
  it("re-keys the open tab (path + name) and activePath, keeping content and dirty state", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.applyUpdate("A-edited"); // dirty must survive the re-key

    s.renamePath("/a.md", "/renamed.md");

    expect(s.activePath).toBe("/renamed.md");
    expect(s.tabAt("/a.md")).toBeNull();
    const t = s.tabAt("/renamed.md")!;
    expect(t.name).toBe("renamed.md");
    expect(t.content).toBe("A-edited");
    expect(s.isDirty(t)).toBe(true);
  });

  it("re-keys closed-stack entries so Ctrl+Shift+T reopens the renamed file", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.discardTab("/a.md"); // closed = [a]
    expect(s.closed.map((t) => t.path)).toEqual(["/a.md"]);

    s.renamePath("/a.md", "/renamed.md");
    expect(s.closed.map((t) => t.path)).toEqual(["/renamed.md"]);
    expect(s.closed[0].name).toBe("renamed.md");

    // Reopen loads from the new path.
    disk["/renamed.md"] = "A-v2";
    const reopened = await s.reopenClosed();
    expect(reopened).toBe("/renamed.md");
    expect(s.active?.content).toBe("A-v2");
  });

  it("a folder rename re-keys the open tab located inside it", async () => {
    const s = new SessionStore();
    disk["/docs/inner.md"] = "I-v1";
    await s.openFile("/docs/inner.md");

    s.renamePath("/docs", "/docs2");

    expect(s.activePath).toBe("/docs2/inner.md");
    expect(s.active?.name).toBe("inner.md");
    expect(s.active?.content).toBe("I-v1");
  });

  it("a folder rename re-keys closed-stack entries inside it, leaving others alone", async () => {
    const s = new SessionStore();
    disk["/docs/inner.md"] = "I-v1";
    await s.openFile("/docs/inner.md");
    s.discardTab("/docs/inner.md"); // closed = [inner]
    await s.openFile("/a.md"); // single tab: /a.md now open

    s.renamePath("/docs", "/docs2");

    expect(s.activePath).toBe("/a.md"); // the open tab is not inside /docs
    expect(s.closed.map((t) => t.path)).toEqual(["/docs2/inner.md"]);
    expect(s.closed[0].name).toBe("inner.md");
  });

  it("a rename does not remap a sibling dir sharing the name prefix", async () => {
    const s = new SessionStore();
    disk["/docs2/inner.md"] = "I-v1";
    await s.openFile("/docs2/inner.md");

    s.renamePath("/docs", "/docsX");

    expect(s.activePath).toBe("/docs2/inner.md"); // unchanged
  });

  it("persists the re-keyed path after the session-save debounce", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.renamePath("/a.md", "/renamed.md");
    vi.advanceTimersByTime(600);
    await vi.waitFor(() => expect(setMock).toHaveBeenCalled());
    const lastSet = setMock.mock.calls.at(-1)!;
    expect(lastSet[0]).toBe("session");
    expect(lastSet[1]).toEqual({ tabs: ["/renamed.md"], active: "/renamed.md" });
  });

  it("is a no-op for a path that is not referenced", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.renamePath("/b.md", "/c.md");
    expect(s.activePath).toBe("/a.md");
    expect(s.tabAt("/a.md")?.name).toBe("a.md");
  });

  it("a rename event arriving AFTER the re-key is ignored (no false 'moved externally')", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    // The app renames /a.md -> /renamed.md and re-keys the tab synchronously.
    disk["/renamed.md"] = "A-v1";
    delete disk["/a.md"];
    s.renamePath("/a.md", "/renamed.md");
    // Then the debounced watcher event arrives (path = new, oldPath = old).
    await s.handleExternalChange([{ path: "/renamed.md", kind: "renamed", oldPath: "/a.md" }]);
    expect(s.active?.error).toBeNull();
    expect(s.active?.content).toBe("A-v1");
  });
});

describe("SessionStore session persistence", () => {
  it("persists the single open tab + active after changes", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    await s.openFile("/b.md"); // replaces /a.md
    vi.advanceTimersByTime(600); // session-save debounce
    await vi.waitFor(() => expect(setMock).toHaveBeenCalled());
    const lastSet = setMock.mock.calls.at(-1)!;
    expect(lastSet[0]).toBe("session");
    expect(lastSet[1]).toEqual({ tabs: ["/b.md"], active: "/b.md" });
  });

  it("restores only the active tab from a (legacy multi-tab) session", async () => {
    sessionData = { tabs: ["/a.md", "/b.md"], active: "/a.md" };
    const s = new SessionStore();
    await s.restoreSession();
    // Single-tab: only the active file is restored.
    expect(s.tabs.map((t) => t.path)).toEqual(["/a.md"]);
    expect(s.activePath).toBe("/a.md");
    expect(s.tabAt("/a.md")?.content).toBe("A-v1");
    expect(s.tabAt("/b.md")).toBeNull();
  });

  it("restores a missing file as an error tab", async () => {
    sessionData = { tabs: ["/gone.md"], active: "/gone.md" };
    const s = new SessionStore();
    await s.restoreSession();
    expect(s.tabs).toHaveLength(1);
    expect(s.active?.error).toContain("not found");
  });

  it("restores to the last tab when the saved active is gone", async () => {
    sessionData = { tabs: ["/a.md"], active: "/gone.md" };
    const s = new SessionStore();
    await s.restoreSession();
    expect(s.activePath).toBe("/a.md");
  });
});

describe("closed-tab stack (Ctrl+Shift+T)", () => {
  it("is empty initially and a no-op when empty", async () => {
    const s = new SessionStore();
    expect(s.closed).toEqual([]);
    expect(await s.reopenClosed()).toBeNull();
  });

  it("pushes closed clean tabs LIFO and reopens the newest first", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.discardTab("/a.md"); // closed = [a], tabs = []
    await s.openFile("/b.md");
    s.discardTab("/b.md"); // closed = [b, a], tabs = []
    expect(s.closed.map((t) => t.path)).toEqual(["/b.md", "/a.md"]);

    const first = await s.reopenClosed();
    expect(first).toBe("/b.md");
    expect(s.activePath).toBe("/b.md");
    expect(s.closed.map((t) => t.path)).toEqual(["/a.md"]);

    const second = await s.reopenClosed();
    expect(second).toBe("/a.md");
    expect(s.closed).toEqual([]);
  });

  it("reopening reloads content from disk (changes made while closed)", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    expect(s.active?.content).toBe("A-v1");
    s.discardTab("/a.md");

    disk["/a.md"] = "A-v2"; // edited externally while closed
    await s.reopenClosed();
    expect(s.active?.content).toBe("A-v2");
  });

  it("reopening an already-open path just keeps it active and pops it", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.discardTab("/a.md"); // closed = [a], tabs = []
    await s.openFile("/a.md"); // reopened from the tree: tab = a
    const reopened = await s.reopenClosed(); // top = a, already open
    expect(reopened).toBe("/a.md");
    expect(s.activePath).toBe("/a.md"); // activated, not duplicated
    expect(s.tabs).toHaveLength(1);
    expect(s.closed).toEqual([]);
  });

  it("dedupes a path already in the closed stack", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.discardTab("/a.md"); // closed = [a], tabs = []
    // Reopen and close /a.md again — it should stay at front, not duplicate.
    await s.openFile("/a.md");
    s.discardTab("/a.md");
    expect(s.closed.map((t) => t.path)).toEqual(["/a.md"]);
    expect(s.closed).toHaveLength(1);
  });

  it("trims the closed stack to CLOSED_TABS_LIMIT", async () => {
    const s = new SessionStore();
    for (let i = 0; i < CLOSED_TABS_LIMIT + 5; i++) {
      disk[`/f${i}.md`] = `F${i}`;
      await s.openFile(`/f${i}.md`); // single-tab: replaces
      s.discardTab(`/f${i}.md`); // push onto the closed stack
    }
    expect(s.closed).toHaveLength(CLOSED_TABS_LIMIT);
    // Newest (last closed) is at the front.
    expect(s.closed[0].path).toBe(`/f${CLOSED_TABS_LIMIT + 4}.md`);
  });

  it("dropClosedUnder removes the exact path and everything under a dir", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.discardTab("/a.md"); // closed = [/a.md]
    await s.openFile("/docs/x.md"); // read fails → error tab, still closable
    s.discardTab("/docs/x.md"); // closed = [/docs/x.md, /a.md]
    await s.openFile("/docs2/y.md");
    s.discardTab("/docs2/y.md"); // closed = [/docs2/y.md, /docs/x.md, /a.md]

    s.dropClosedUnder("/docs");

    expect(s.closed.map((t) => t.path)).toEqual(["/docs2/y.md", "/a.md"]);
  });

  it("dropClosedUnder is a no-op when nothing matches", async () => {
    const s = new SessionStore();
    await s.openFile("/a.md");
    s.discardTab("/a.md");

    s.dropClosedUnder("/zzz");

    expect(s.closed.map((t) => t.path)).toEqual(["/a.md"]);
  });
});

describe("dirty detection (no serialization noise)", () => {
  it("an unedited markdown tab stays clean after commitActiveDoc", async () => {
    // Non-canonical input: the editor normalizes `*` bullets to `-`, so
    // getMarkdown(doc) !== original. The old commitActive re-serialized and
    // wrote that back into `content`, falsely marking a clean tab dirty.
    disk["/stars.md"] = "* one\n* two";
    const s = new SessionStore();
    await s.openFile("/stars.md");
    const original = s.active!.content;
    expect(original).toBe("* one\n* two");

    // Prove the premise: the editor's re-serialization really differs.
    const e = new Editor({ extensions: createExtensions(), content: original });
    const canonical = getMarkdown(e);
    e.destroy();
    expect(canonical).not.toBe(original);

    // Simulate what +page.commitActive does on a tab switch: sync the doc
    // cache only. Content must remain the original and the tab must be clean.
    s.commitActiveDoc("doc" as unknown as PmNode);
    expect(s.active!.content).toBe(original);
    expect(s.isDirty(s.active!)).toBe(false);
  });

  it("a real edit still marks the tab dirty", async () => {
    disk["/stars.md"] = "* one\n* two";
    const s = new SessionStore();
    await s.openFile("/stars.md");
    s.applyUpdate("- one\n- two\n- three");
    expect(s.isDirty(s.active!)).toBe(true);
  });
});

describe("EOL helpers", () => {
  it("normalizes CRLF to LF and detects crlf", () => {
    expect(normalizeEol("a\r\nb\r\n")).toEqual({ content: "a\nb\n", eol: "crlf" });
  });
  it("passes LF through and detects lf", () => {
    expect(normalizeEol("a\nb")).toEqual({ content: "a\nb", eol: "lf" });
  });
  it("handles an empty string as lf", () => {
    expect(normalizeEol("")).toEqual({ content: "", eol: "lf" });
  });
  it("denormalizeEol restores CRLF", () => {
    expect(denormalizeEol("a\nb\n", "crlf")).toBe("a\r\nb\r\n");
  });
  it("denormalizeEol leaves LF unchanged", () => {
    expect(denormalizeEol("a\nb\n", "lf")).toBe("a\nb\n");
  });
});
