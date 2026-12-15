/**
 * HTML/attribute escaping shared by the custom node renderers (math,
 * footnote). Kept in one place so the escaping rules stay in sync.
 */

/** Escape a value for inclusion in an HTML text/element body. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Escape a value for use inside a double-quoted HTML attribute. */
export function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/'/g, "&#39;");
}
