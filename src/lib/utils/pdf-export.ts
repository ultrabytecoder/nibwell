/**
 * PDF export via the WebView's native print/Save-to-PDF pipeline.
 *
 * Sets `document.title` to the active file's stem before calling `window.print()`
 * so the OS Save-to-PDF dialog pre-fills `<filename>.pdf`, and restores the
 * original window title on `afterprint`.
 */

const DEFAULT_TITLE = "Nibwell — Markdown Editor";

/** Strip the final file extension (e.g. "notes.md" -> "notes"). */
export function pdfBaseTitle(fileName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed) return "document";
  const dot = trimmed.lastIndexOf(".");
  if (dot <= 0) return trimmed;
  return trimmed.slice(0, dot);
}

/** Trigger the OS print / Save-to-PDF dialog for the given document name. */
export function printDocumentAsPdf(fileName: string): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const prevTitle = document.title || DEFAULT_TITLE;
  document.title = pdfBaseTitle(fileName);

  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    document.title = prevTitle;
    window.removeEventListener("afterprint", restore);
  };

  window.addEventListener("afterprint", restore, { once: true });
  try {
    window.print();
  } finally {
    // Some WebViews resolve `window.print()` synchronously after dialog close
    // without firing `afterprint` reliably — schedule a fallback restore.
    setTimeout(restore, 500);
  }
}
