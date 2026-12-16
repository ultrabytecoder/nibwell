/**
 * Local images: the document-relative `src` stored in the node is a URL
 * (percent-encoded; `encodeURI` form with `/` kept as separators) and is
 * mapped to an asset-protocol URL at render time. Image bytes from paste /
 * drag-drop / import / clipboard are saved next to the document (in the
 * same directory).
 */

import Image from "@tiptap/extension-image";
import { Extension, mergeAttributes } from "@tiptap/core";
import type { Editor, AnyExtension } from "@tiptap/core";
import type { MarkdownSerializerState } from "prosemirror-markdown";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { Node as PmNode } from "@tiptap/pm/model";
import type { MarkdownIt } from "markdown-it";

import { readFileBytes, resolveImagePath, saveClipboardImage, saveImage } from "$lib/ipc/commands";
import { toasts } from "$lib/stores/toast.svelte";

/**
 * Directory the current document lives in. Used to map relative image
 * sources to absolute paths for the asset protocol. Null when no document
 * is open (or in non-Tauri test environments).
 *
 * NOTE: single-editor constraint — the app mounts exactly one editor and
 * `setImageBaseDir` is called on every document load, so the module-level
 * value always describes the active document. Multi-editor / split view is
 * not supported.
 *
 * If multi-editor is ever needed, replace (imageBaseDir, baseDirGen) with a
 * `WeakMap<Editor, { dir: string | null, gen: number }>` — do not add a
 * second editor without revisiting this.
 */
let imageBaseDir: string | null = null;
/** Bumped on every base-dir change; async insertions compare it to detect
 *  that the document was swapped while the bytes were in flight. */
let baseDirGen = 0;

export function setImageBaseDir(dir: string | null): void {
  imageBaseDir = dir;
  baseDirGen++;
}

export function getImageBaseDir(): string | null {
  return imageBaseDir;
}

/** True when running inside the Tauri webview (not browser dev / jsdom). */
function isTauri(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== "undefined"
  );
}

const REMOTE_SRC = /^(https?:|data:|blob:|asset:)/i;

/**
 * Percent-encode a document-relative filesystem path for storage as a URL.
 * `encodeURI` keeps `/` separators and only escapes characters markdown-it
 * would itself escape (space, tab, non-ASCII, …); `decodeURIComponent` in
 * `resolveImageSrc` is the exact inverse, so any filename round-trips
 * without ambiguity — including ones with a *literal* `%` sequence in the
 * name (encoded to `%25…`, never double-decoded).
 */
export function encodeRelPath(rel: string): string {
  return encodeURI(rel.replace(/\\/g, "/"));
}

/**
 * Map a stored image `src` to something the browser can load:
 * - remote / data / blob URLs pass through
 * - relative paths (stored URL-encoded) are decoded to a filesystem path,
 *   resolved lexically against the document dir (a `..` escaping the doc
 *   dir is rejected — raw markdown could otherwise point the asset
 *   protocol at arbitrary files), and converted to an asset-protocol URL
 *   (falls back to the plain path outside Tauri)
 */
export function resolveImageSrc(
  src: string | null | undefined,
  baseDir: string | null = imageBaseDir,
): string | null {
  if (!src) return src ?? null;
  if (REMOTE_SRC.test(src)) return src;
  if (!baseDir) return src;
  // Stored relative src is a URL; decode to the filesystem path. A lone
  // `%` (malformed hand-written markdown) is not a valid sequence — fall
  // back to the raw string rather than throwing.
  let path: string;
  try {
    path = decodeURIComponent(src);
  } catch {
    path = src;
  }
  const base = baseDir.replace(/\\/g, "/").replace(/\/+$/, "");
  const rel = path.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts: string[] = [];
  for (const seg of rel.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null; // escapes the document dir
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  const abs = `${base}/${parts.join("/")}`;
  const tauri = (
    globalThis as {
      window?: { __TAURI_INTERNALS__?: { convertFileSrc?: (p: string, proto?: string) => string } };
    }
  ).window?.__TAURI_INTERNALS__;
  if (typeof tauri?.convertFileSrc === "function") {
    return tauri.convertFileSrc(abs, "asset");
  }
  return abs;
}

/**
 * Build the markdown string for an image: `![alt](dest "title")`.
 * Shared by the image node's serializer and the table serializer (image
 * cells must be emitted inline, without `closeBlock`).
 *
 * `src` is the stored URL form (already percent-encoded, so the plain
 * destination form is always valid); the angle-bracket branch only fires
 * for defensive robustness if a literal space/paren slips through.
 *
 * - alt: newlines flattened, `\` and `]` escaped
 * - title: `\` and `"` escaped
 */
export function imageMarkdownString(src: string, alt: string, title: string | null): string {
  const escapedAlt = alt
    .replace(/[\n\r]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\]/g, "\\]");
  let dest: string;
  if (/[ \t()<>]/.test(src)) {
    // Angle-bracket form: a literal paren (which `encodeURI` leaves as-is)
    // cannot be represented in the plain destination form. The `<`/`>`
    // replacement is defensive (stored URLs already have them encoded).
    dest = `<${src.replace(/</g, "%3C").replace(/>/g, "%3E")}>`;
  } else {
    dest = src;
  }
  let out = "![" + escapedAlt + "](" + dest;
  if (title) {
    const escapedTitle = title.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    out += ' "' + escapedTitle + '"';
  }
  out += ")";
  return out;
}

/** Context TipTap binds to `addAttributes` (the parent chain's function). */
interface AttrsContext {
  parent?: (() => Record<string, unknown>) | null;
}

/** Image node with the local `src` mapping in its rendered `<img>`. */
export const ImageLocal = Image.extend({
  addAttributes() {
    const parent = (this as AttrsContext).parent?.() ?? {};
    return {
      ...parent,
      src: {
        ...((parent.src ?? {}) as Record<string, unknown>),
        parseHTML: (el: HTMLElement) => {
          const raw = el.getAttribute("src");
          if (raw == null) return null;
          // Store the destination verbatim. markdown-it percent-encodes
          // unsafe chars (space, tab, non-ASCII) in the destination but
          // never re-encodes an existing `%` sequence, so `raw` is a
          // well-formed relative URL (or a remote URL). Decoding to a
          // filesystem path happens in resolveImageSrc at render time —
          // the exact inverse of encodeRelPath at store time. This avoids
          // the double-decode a blanket decodeURIComponent here would
          // cause for filenames with a *literal* `%XX` sequence.
          return raw;
        },
      },
    };
  },

  renderHTML({ node, HTMLAttributes }) {
    const src = resolveImageSrc(node.attrs.src as string | null);
    return ["img", mergeAttributes(this.options.HTMLAttributes, { ...HTMLAttributes, src })];
  },

  addStorage() {
    return {
      markdown: {
        parse: {
          /**
           * Allow `data:image/*` destinations — embedded images (AI
           * generators embed SVG diagrams as base64 data URIs). markdown-it's
           * default allows only gif/png/jpeg/webp; an SVG inside `<img>`
           * renders in the browser's secure-static mode (no script
           * execution), so allowing it here is safe. Everything else keeps
           * the markdown-it default: `javascript:`, `vbscript:`, `file:` and
           * non-image `data:` (e.g. `data:text/html`) stay blocked — both
           * the image and the link rule consult `validateLink`.
           */
          setup(md: MarkdownIt): void {
            md.validateLink = (url: string): boolean => {
              const str = url.trim().toLowerCase();
              if (/^data:image\//.test(str)) return true;
              if (/^(vbscript|javascript|file):/.test(str)) return false;
              if (/^data:/.test(str)) return false;
              return true;
            };
          },
        },
        // Same as prosemirror-markdown's default image spec, but the image
        // is a block node in our schema (inline: false) — closeBlock gives
        // the blank line that separates it from the following block.
        serialize(state: MarkdownSerializerState, node: PmNode) {
          const src = (node.attrs.src ?? null) as string | null;
          if (!src) return;
          state.write(
            imageMarkdownString(
              src,
              (node.attrs.alt ?? "") as string,
              (node.attrs.title ?? null) as string | null,
            ),
          );
          state.closeBlock(node);
        },
      },
    };
  },
});

// ---------------------------------------------------------------------------
// Insertion helpers
// ---------------------------------------------------------------------------

function extFromName(name: string): string {
  const dot = name.lastIndexOf(".");
  const raw = dot >= 0 ? name.slice(dot + 1) : "";
  const clean = raw.toLowerCase().replace(/[^a-z0-9]/g, "");
  return clean || "png";
}

/**
 * Insert an image node with the given stored `src` at `pos`.
 *
 * `tr.insert` splits the surrounding text block (paragraph, code block, …)
 * when `pos` falls inside one, so the image lands exactly at the cursor.
 * After insertion the cursor is placed AFTER the image so the user can
 * continue typing; when no forward text position exists (image at the end
 * of the document, or followed by another non-text node), an empty
 * paragraph is inserted after the image and the cursor is placed in it.
 *
 * Shared by all insertion paths (paste, drag-drop, import, clipboard).
 */
export function insertImageAt(view: EditorView, pos: number, src: string): void {
  const { state } = view;
  const node = state.schema.nodes.image.create({ src });
  const tr = state.tr.insert(pos, node);

  // Locate the node that was just inserted. `tr.mapping.map(pos)` lands
  // within two positions of the new node's start in every case (boundary
  // insert: start = m-1; mid-block split: m-2; split at a block's end:
  // m+1 — verified for paragraphs, code blocks, and lists), so a small
  // window suffices and the scan stays O(1). Matching on `src` skips
  // unrelated images; among candidates the one nearest the mapped position
  // is the new node (a pre-existing image with the same src can only be
  // found *further* from it).
  const m = tr.mapping.map(pos);
  let imageStart = -1;
  let imageDist = Infinity;
  const lo = Math.max(0, m - 2);
  const hi = Math.min(tr.doc.content.size, m + 1);
  for (let p = lo; p <= hi; p++) {
    const n = tr.doc.nodeAt(p);
    if (n && n.type.name === "image" && n.attrs.src === src) {
      const d = Math.abs(p - m);
      if (d < imageDist) {
        imageStart = p;
        imageDist = d;
      }
    }
  }
  const anchor = imageStart < 0 ? m : imageStart + node.nodeSize;
  const sel = TextSelection.near(tr.doc.resolve(Math.min(anchor, tr.doc.content.size)), 1);
  if (imageStart < 0 || !(sel instanceof TextSelection) || sel.$from.pos < anchor) {
    // No forward text position: cursor goes into a fresh empty paragraph
    // after the image.
    const p = state.schema.nodes.paragraph.create();
    tr.insert(anchor, p);
    tr.setSelection(TextSelection.create(tr.doc, anchor + 1));
  } else {
    tr.setSelection(sel);
  }

  tr.scrollIntoView();
  view.dispatch(tr);
}

/**
 * Save the file's bytes next to the document and insert the result.
 * Never throws — failures are logged (the caller fired this with `void`).
 * Aborts the insertion when the document was swapped mid-flight (tab
 * switch): the bytes are saved to the right place, but inserting them into
 * the new document would corrupt it.
 */
async function saveAndInsert(view: EditorView, pos: number, file: File): Promise<void> {
  const base = imageBaseDir;
  const gen = baseDirGen;
  if (!base) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (gen !== baseDirGen) return; // document swapped while reading the file
    // Tauri's IPC bridge converts Uint8Array → number[] in its JSON replacer,
    // so passing it directly is the same as Array.from(bytes) without the
    // intermediate allocation here.
    const rel = await saveImage(base, bytes, extFromName(file.name));
    if (gen !== baseDirGen) return; // document swapped while bytes were in flight
    const safePos = Math.min(pos, view.state.doc.content.size);
    insertImageAt(view, safePos, encodeRelPath(rel));
  } catch (e) {
    console.error("Image save failed:", e);
    toasts.error("Could not save the image");
  }
}

/** First image file among a list, if any. */
function findImageFile(files: Iterable<File>): File | null {
  for (const f of files) {
    if (f.type.startsWith("image/")) return f;
  }
  return null;
}

/**
 * Read the OS clipboard image via Tauri (read + PNG encode + file write all
 * happen on the Rust side — no pixels cross IPC), then insert a reference
 * at the captured cursor position. Paste-fallback flavor: silent on "no
 * image on the clipboard" (the user pressed Ctrl+V and there was nothing to
 * paste), toasted on real failures.
 *
 * Never throws. Aborts the insertion when the document was swapped while
 * the IPC round-trip was in flight.
 */
async function insertClipboardImageFromView(view: EditorView): Promise<void> {
  const base = imageBaseDir;
  const gen = baseDirGen;
  if (!base) return; // no document — silent
  const pos = view.state.selection.to;
  try {
    const rel = await saveClipboardImage(base);
    if (gen !== baseDirGen) return; // document swapped mid-flight
    const safePos = Math.min(pos, view.state.doc.content.size);
    insertImageAt(view, safePos, encodeRelPath(rel));
  } catch (e: unknown) {
    if ((e as { kind?: string })?.kind === "ClipboardNoImage") return; // silent
    console.error("Clipboard image insert failed:", e);
    toasts.error("Could not insert the clipboard image");
  }
}

/**
 * Insert an image from the system clipboard at the current cursor position.
 * Public entry point for the toolbar button, command palette, and the
 * Mod+Shift+V shortcut. Unlike the paste fallback, "no image on the
 * clipboard" gets a toast (the user explicitly asked for an image).
 *
 * Never throws. Aborts the insertion when the document was swapped while
 * the IPC round-trip was in flight.
 */
export async function insertClipboardImage(editor: Editor): Promise<void> {
  if (!isTauri()) {
    toasts.info("Clipboard image insertion requires the desktop app");
    return;
  }
  const base = imageBaseDir;
  const gen = baseDirGen;
  if (!base) {
    toasts.info("Open a document first");
    return;
  }
  const view = editor.view;
  const pos = editor.state.selection.to;
  try {
    const rel = await saveClipboardImage(base);
    if (gen !== baseDirGen) return; // document swapped mid-flight
    const safePos = Math.min(pos, view.state.doc.content.size);
    insertImageAt(view, safePos, encodeRelPath(rel));
    toasts.success("Image inserted from clipboard");
  } catch (e: unknown) {
    if ((e as { kind?: string })?.kind === "ClipboardNoImage") {
      toasts.info("No image on the clipboard");
      return;
    }
    console.error("Clipboard image insert failed:", e);
    toasts.error("Could not insert the clipboard image");
  }
}

const imageIOPKey = new PluginKey("nibwellImageIO");

/** Paste / drag-drop of image files → save next to the document and insert. */
export function imageIOPlugin(): Plugin {
  return new Plugin({
    key: imageIOPKey,
    props: {
      handlePaste(view: EditorView, event: ClipboardEvent): boolean {
        const cd = event.clipboardData;
        if (!cd) return false;

        // Layer A: image file exposed by the DOM paste event (works when the
        // source app puts a File on the clipboard — file managers, many
        // image editors).
        const file = cd.files && cd.files.length > 0 ? findImageFile(cd.files) : null;
        if (file) {
          event.preventDefault();
          void saveAndInsert(view, view.state.selection.to, file);
          return true;
        }

        // Layer B: pasteable text/HTML content — let the default paste
        // handler run so text pastes are never intercepted.
        if (cd.getData("text/plain") || cd.getData("text/html")) return false;

        // Layer C: no files, no text — the OS clipboard may hold an image
        // the DOM event did not expose (common on Linux/WebKitGTK with
        // screenshot tools). Read the native clipboard; the DOM had
        // nothing, so preventDefault is safe.
        if (isTauri()) {
          event.preventDefault();
          void insertClipboardImageFromView(view);
          return true;
        }

        return false;
      },
      handleDrop(view: EditorView, event: DragEvent): boolean {
        const files = event.dataTransfer?.files;
        if (!files || files.length === 0) return false;
        const file = findImageFile(files);
        if (!file) return false;
        event.preventDefault();
        const coords = { left: event.clientX, top: event.clientY };
        const pos = view.posAtCoords(coords);
        if (pos == null) return true;
        void saveAndInsert(view, pos.pos, file);
        return true;
      },
    },
  });
}

/**
 * Import an existing image file selected in a dialog:
 * - if it already lives inside the document dir → reference it in place
 *   (document-relative path)
 * - otherwise → copy its bytes next to the document
 *
 * Never throws — the toolbar fires this with `void`; failures are logged.
 * Aborts the insertion when the document was swapped mid-flight (the user
 * switched tabs while the bytes were in flight).
 */
export async function importImageFile(editor: Editor, absolutePath: string): Promise<void> {
  try {
    const base = imageBaseDir;
    if (!base) return;
    const view = editor.view;
    const pos = editor.state.selection.to;
    const gen = baseDirGen;

    const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
    const b = norm(base);
    const a = norm(absolutePath);

    if (a.startsWith(`${b}/`)) {
      const rel = a.slice(b.length + 1);
      try {
        const resolved = await resolveImagePath(base, rel);
        // The document may have been swapped while the IPC round-trip was
        // in flight; `rel` is relative to the *old* doc dir, so inserting
        // it into the new document would create a dangling reference.
        if (resolved && gen === baseDirGen) {
          // Store the URL-encoded form (spaces/unicode → %XX); the raw
          // filesystem `rel` is what the Rust containment check above used.
          insertImageAt(view, Math.min(pos, view.state.doc.content.size), encodeRelPath(rel));
          return;
        }
      } catch {
        // falls through to the copy path
      }
    }

    const bytes = await readFileBytes(absolutePath);
    const name = absolutePath.replace(/.*[\\/]/, "");
    const file = new File([new Uint8Array(bytes)], name, {
      type: "application/octet-stream",
    });
    await saveAndInsert(view, pos, file);
  } catch (e) {
    console.error("Image import failed:", e);
    toasts.error("Could not import the image");
  }
}

export function imageExtensions(): AnyExtension[] {
  return [
    // allowBase64: @tiptap/extension-image's default parse rule excludes
    // `data:` srcs (`img[src]:not([src^="data:"])`), which drops every
    // embedded (data-URI) image at DOM-parse time. Embedded images are a
    // first-class source here (AI-generated SVG diagrams), so accept them.
    ImageLocal.configure({ allowBase64: true }),
    Extension.create({
      name: "nibwellImageIO",
      addProseMirrorPlugins() {
        return [imageIOPlugin()];
      },
    }),
  ];
}
