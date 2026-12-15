import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Editor, type JSONContent } from "@tiptap/core";
import { invoke } from "@tauri-apps/api/core";
import type { Slice } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import {
  imageIOPlugin,
  insertClipboardImage,
  insertImageAt,
  setImageBaseDir,
} from "$lib/tiptap/extensions/image-local";
import { createExtensions } from "$lib/tiptap/editor";
import { toasts } from "$lib/stores/toast.svelte";

// The entire clipboard read/encode/save happens in Rust; the frontend only
// ever calls invoke("save_clipboard_image", ...) / invoke("save_image", ...).
// Preserve the real module's other exports (Channel, etc.) and stub only
// `invoke`, so the rest of the extension graph loads normally under jsdom.
vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: vi.fn() };
});

type WindowWithInternals = Window & {
  __TAURI_INTERNALS__?: { convertFileSrc?: (p: string, proto?: string) => string };
};

function makeEditor(md: string): Editor {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const ed = new Editor({ element: el, extensions: createExtensions(), content: md });
  return ed;
}

function setTauri(on: boolean): void {
  const w = window as WindowWithInternals;
  if (on) w.__TAURI_INTERNALS__ = {};
  else delete w.__TAURI_INTERNALS__;
}

/** Structural fake of the parts of `DataTransfer` that `handlePaste` reads. */
interface FakeClipboardData {
  files: File[];
  items: unknown[];
  types: string[];
  getData: ReturnType<typeof vi.fn>;
}

/** Build a paste event with a fake clipboardData. jsdom has no
 *  ClipboardEvent; `handlePaste` only reads `clipboardData` and
 *  `preventDefault`, so a plain Event suffices. */
function makePasteEvent(cd: FakeClipboardData): ClipboardEvent {
  const ev = new Event("paste") as ClipboardEvent;
  Object.defineProperty(ev, "clipboardData", { value: cd });
  return ev;
}

function emptyCd(): FakeClipboardData {
  return {
    files: [],
    items: [],
    types: [],
    getData: vi.fn().mockReturnValue(""),
  };
}

/** The `src` attrs of every image node in the document (JSON form). */
function imageSrcs(ed: Editor): (string | undefined)[] {
  return (ed.getJSON().content ?? [])
    .filter((n: JSONContent) => n.type === "image")
    .map((n: JSONContent) => (n.attrs as { src?: string } | undefined)?.src);
}

/** The 3rd `handlePaste` argument — the slice of the current selection. */
function pasteSlice(ed: Editor): Slice {
  return ed.state.selection.content();
}

/** Invoke the plugin's `handlePaste` hook. PM types the hook with a
 *  `this: Plugin` receiver that doesn't apply when called directly in
 *  tests, so the signature is cast to the plain (view, event, slice) form. */
function handlePaste(ed: Editor, ev: ClipboardEvent): boolean {
  const fn = imageIOPlugin().props.handlePaste;
  if (!fn) throw new Error("handlePaste hook missing");
  return (
    (fn as (
      view: EditorView,
      event: ClipboardEvent,
      slice: Slice,
    ) => boolean | void)(ed.view, ev, pasteSlice(ed)) === true
  );
}

beforeEach(() => {
  vi.mocked(invoke).mockReset();
});

afterEach(() => {
  setImageBaseDir(null);
  setTauri(false);
  document.body.innerHTML = "";
});

describe("insertClipboardImage (dedicated command)", () => {
  it("reads the clipboard via IPC, saves, and inserts an image node", async () => {
    setTauri(true);
    setImageBaseDir("/docs");
    const ed = makeEditor("hello");
    vi.mocked(invoke).mockResolvedValue("abc123.png");

    await insertClipboardImage(ed);

    expect(invoke).toHaveBeenCalledWith("save_clipboard_image", { baseDir: "/docs" });
    const images = imageSrcs(ed);
    expect(images).toHaveLength(1);
    expect(images[0]).toBe("abc123.png");
  });

  it("shows an info toast when the clipboard has no image", async () => {
    setTauri(true);
    setImageBaseDir("/docs");
    const ed = makeEditor("hello");
    const info = vi.spyOn(toasts, "info");
    vi.mocked(invoke).mockRejectedValue({ kind: "ClipboardNoImage", message: "" });

    await insertClipboardImage(ed);

    expect(info).toHaveBeenCalledWith("No image on the clipboard");
    const images = imageSrcs(ed);
    expect(images).toHaveLength(0);
    info.mockRestore();
  });

  it("shows an error toast on generic IPC failure", async () => {
    setTauri(true);
    setImageBaseDir("/docs");
    const ed = makeEditor("hello");
    const error = vi.spyOn(toasts, "error");
    vi.mocked(invoke).mockRejectedValue({ kind: "Io", message: "disk full" });

    await insertClipboardImage(ed);

    expect(error).toHaveBeenCalledWith("Could not insert the clipboard image");
    const images = imageSrcs(ed);
    expect(images).toHaveLength(0);
    error.mockRestore();
  });

  it("aborts when the document was swapped mid-flight", async () => {
    setTauri(true);
    setImageBaseDir("/docs");
    const ed = makeEditor("hello");
    let release!: () => void;
    vi.mocked(invoke).mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve("abc123.png");
        }),
    );

    const p = insertClipboardImage(ed);
    setImageBaseDir("/other"); // tab switch while the IPC round-trip is in flight
    release();
    await p;

    const images = imageSrcs(ed);
    expect(images).toHaveLength(0);
  });

  it("does not call IPC outside Tauri", async () => {
    setTauri(false);
    setImageBaseDir("/docs");
    const ed = makeEditor("hello");
    const info = vi.spyOn(toasts, "info");

    await insertClipboardImage(ed);

    expect(invoke).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith("Clipboard image insertion requires the desktop app");
    info.mockRestore();
  });

  it("shows an info toast when no document is open", async () => {
    setTauri(true);
    setImageBaseDir(null);
    const ed = makeEditor("hello");
    const info = vi.spyOn(toasts, "info");

    await insertClipboardImage(ed);

    expect(invoke).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith("Open a document first");
    info.mockRestore();
  });
});

describe("handlePaste layers", () => {
  it("layer A: image file in clipboardData.files is saved and inserted", async () => {
    setImageBaseDir("/docs");
    const ed = makeEditor("hello");
    vi.mocked(invoke).mockResolvedValue("def456.png");
    const cd = emptyCd();
    cd.files = [new File(["x"], "shot.png", { type: "image/png" })];
    const ev = makePasteEvent(cd);
    const prevent = vi.spyOn(ev, "preventDefault");

    const handled = handlePaste(ed, ev);

    expect(handled).toBe(true);
    expect(prevent).toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("save_image", expect.anything());
    });
    const images = imageSrcs(ed);
    expect(images).toHaveLength(1);
    expect(images[0]).toBe("def456.png");
  });

  it("layer B: text/plain content is not intercepted", () => {
    setImageBaseDir("/docs");
    const ed = makeEditor("hello");
    const cd = emptyCd();
    cd.types = ["text/plain"];
    cd.getData.mockReturnValue("some text");
    const ev = makePasteEvent(cd);
    const prevent = vi.spyOn(ev, "preventDefault");

    const handled = handlePaste(ed, ev);

    expect(handled).toBe(false);
    expect(prevent).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("layer C: empty DOM clipboard in Tauri falls back to the native clipboard", async () => {
    setTauri(true);
    setImageBaseDir("/docs");
    const ed = makeEditor("hello");
    vi.mocked(invoke).mockResolvedValue("ghi789.png");
    const ev = makePasteEvent(emptyCd());
    const prevent = vi.spyOn(ev, "preventDefault");

    const handled = handlePaste(ed, ev);

    expect(handled).toBe(true);
    expect(prevent).toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("save_clipboard_image", { baseDir: "/docs" });
    });
    const images = imageSrcs(ed);
    expect(images).toHaveLength(1);
    expect(images[0]).toBe("ghi789.png");
  });

  it("layer C: outside Tauri the empty paste is not intercepted", () => {
    setTauri(false);
    setImageBaseDir("/docs");
    const ed = makeEditor("hello");
    const ev = makePasteEvent(emptyCd());

    const handled = handlePaste(ed, ev);

    expect(handled).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("layer C: ClipboardNoImage aborts silently (no toast, no insert)", async () => {
    setTauri(true);
    setImageBaseDir("/docs");
    const ed = makeEditor("hello");
    const info = vi.spyOn(toasts, "info");
    const error = vi.spyOn(toasts, "error");
    vi.mocked(invoke).mockRejectedValue({ kind: "ClipboardNoImage" });
    const ev = makePasteEvent(emptyCd());

    const handled = handlePaste(ed, ev);

    expect(handled).toBe(true);
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("save_clipboard_image", { baseDir: "/docs" });
    });
    // give the (void) fallback promise a tick to settle
    await new Promise((r) => setTimeout(r, 10));
    const images = imageSrcs(ed);
    expect(images).toHaveLength(0);
    expect(info).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    info.mockRestore();
    error.mockRestore();
  });
});

describe("insertImageAt selection behavior", () => {
  it("places the cursor after the image when inserted between paragraphs", () => {
    const ed = makeEditor("before\n\nafter");
    setImageBaseDir("/docs");
    // Positions: p("before") [0..8), p("after") [8..15); 8 is the boundary.
    insertImageAt(ed.view, 8, "x.png");

    const content = ed.getJSON().content ?? [];
    expect(content.map((n: JSONContent) => n.type)).toEqual([
      "paragraph",
      "image",
      "paragraph",
    ]);
    // Cursor in the second paragraph (just after the image): the image is
    // [8..9), p("after") is [9..16), its first text position is 10.
    expect(ed.state.selection.from).toBe(10);
  });

  it("splits a mid-paragraph cursor and lands after the image", () => {
    const ed = makeEditor("Hello World");
    setImageBaseDir("/docs");
    // pos 6 is between "Hello" and " World" inside the paragraph.
    insertImageAt(ed.view, 6, "x.png");

    const content = ed.getJSON().content ?? [];
    expect(content.map((n: JSONContent) => n.type)).toEqual([
      "paragraph",
      "image",
      "paragraph",
    ]);
    // Cursor in the " World" half, after the image.
    const sel = ed.state.selection;
    expect(sel.from).toBeGreaterThan(6);
    const $from = sel.$from;
    expect($from.parent.textContent).toBe(" World");
  });

  it("inserts a trailing paragraph when the image lands at the end of the document", () => {
    const ed = makeEditor("text");
    setImageBaseDir("/docs");
    // pos 6 = end of the doc (top-level, after the paragraph [0..6)).
    insertImageAt(ed.view, 6, "x.png");

    const content = ed.getJSON().content ?? [];
    expect(content.map((n: JSONContent) => n.type)).toEqual([
      "paragraph",
      "image",
      "paragraph",
    ]);
    // Cursor in the fresh trailing empty paragraph.
    const sel = ed.state.selection;
    expect(sel.$from.parent.textContent).toBe("");
    expect(sel.$from.parent.type.name).toBe("paragraph");
  });

  it("inserts a trailing paragraph when the cursor is at the end of a block", () => {
    const ed = makeEditor("text");
    setImageBaseDir("/docs");
    // pos 5 = just after the "text" text, still inside the paragraph.
    insertImageAt(ed.view, 5, "x.png");

    const content = ed.getJSON().content ?? [];
    expect(content.map((n: JSONContent) => n.type)).toEqual([
      "paragraph",
      "image",
      "paragraph",
    ]);
    const sel = ed.state.selection;
    expect(sel.$from.parent.textContent).toBe("");
    expect(sel.$from.parent.type.name).toBe("paragraph");
  });

  it("splits a code block and places the cursor in the second half", () => {
    const ed = makeEditor("```\ncode\n```\n\npara");
    setImageBaseDir("/docs");
    // pos 3 is between "co" and "de" inside the code block.
    insertImageAt(ed.view, 3, "x.png");

    const content = ed.getJSON().content ?? [];
    expect(content.map((n: JSONContent) => n.type)).toEqual([
      "codeBlock",
      "image",
      "codeBlock",
      "paragraph",
    ]);
    // Cursor inside the second code block, right after the image.
    const sel = ed.state.selection;
    expect(sel.$from.parent.type.name).toBe("codeBlock");
    expect(sel.$from.parent.textContent).toBe("de");
  });

  it("identifies the newly inserted node when an equal-src image already exists", () => {
    const ed = makeEditor("![](x.png)\n\ntext");
    setImageBaseDir("/docs");
    // pos 4 is between "x" and "t" in the "text" paragraph; the existing
    // ![](x.png) carries the same src and must not be selected.
    insertImageAt(ed.view, 4, "x.png");

    const content = ed.getJSON().content ?? [];
    expect(content.map((n: JSONContent) => n.type)).toEqual([
      "image",
      "paragraph",
      "image",
      "paragraph",
    ]);
    // Cursor in the "xt" half (the split of "text"), after the NEW image.
    const sel = ed.state.selection;
    expect(sel.$from.parent.textContent).toBe("xt");
  });
});
