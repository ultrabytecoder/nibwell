/**
 * Pure path helpers for the tree panel and file-creation flows.
 *
 * Paths carry platform separators exactly as the backend reports them
 * (`/` on POSIX, `\` on Windows), so these helpers must not assume a single
 * separator. They are pure (no IPC, no FS) and unit-tested.
 */

/**
 * Join a directory path and a single file/folder name.
 *
 * - A trailing separator on `dir` is not duplicated: `"/home/" + "a"` →
 *   `"/home/a"`, `"C:\\Users\\" + "a"` → `"C:\\Users\\a"`.
 * - A bare Windows drive root `"C:"` gains a backslash.
 * - Otherwise the separator follows `dir`'s own convention (`\` when the
 *   dir contains a backslash, else `/`).
 */
export function joinPath(dir: string, name: string): string {
  if (/[\\/]$/.test(dir)) return dir + name;
  if (/^[A-Za-z]:$/.test(dir)) return dir + "\\" + name;
  const sep = dir.includes("\\") ? "\\" : "/";
  return dir + sep + name;
}

/**
 * The directory a document file lives in (used to save images next to it and
 * to resolve relative image references), or `null` when the path has no
 * directory component at all.
 *
 * Handles the root-level cases that a naive `slice(0, lastSep)` gets wrong:
 * `"/foo.md"` → `"/"`, `"C:\\foo.md"` → `"C:\\"` (a bare `"C:"` is the
 * drive-relative form, not the root directory), `"b.md"` → `null`.
 */
export function docDirOf(path: string): string | null {
  const lastSep = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (lastSep < 0) return null; // bare filename, no directory
  if (lastSep === 0) return path[0]; // root: the separator itself ("/" or "\\")
  if (lastSep === 2 && path[1] === ":") return path.slice(0, 3); // drive root "C:\" / "C:/"
  return path.slice(0, lastSep);
}

/**
 * True when the last path segment carries an extension, per the POSIX rule:
 * a dot located after the first character of the segment.
 * `"notes.txt"` → true, `"notes"` → false, `".env"` → false (dotfile),
 * `".env.txt"` → true.
 */
export function hasExtension(name: string): boolean {
  const base = name.split(/[\\/]/).pop() ?? name;
  return base.indexOf(".", 1) > 0;
}

/**
 * True when `name` is a safe single path segment: non-empty, not `"."` /
 * `".."`, and free of separators and NUL bytes. Callers trim whitespace
 * first; surrounding spaces are allowed here.
 */
export function isValidFileName(name: string): boolean {
  if (name.length === 0) return false;
  if (name === "." || name === "..") return false;
  return !name.includes("/") && !name.includes("\\") && !name.includes("\0");
}

/**
 * Re-key `p` after `oldPath` was renamed to `newPath` on disk:
 * - `p === oldPath` → `newPath` (the renamed node itself);
 * - `p` is located underneath the renamed DIRECTORY → `newPath` + the same
 *   remainder (a directory rename moves all of its contents);
 * - otherwise → `p` unchanged.
 *
 * The prefix match includes the separator, so renaming `/docs` never
 * remaps a sibling like `/docs2/x.md`. `oldPath` is expected without a
 * trailing separator (tree node paths), except roots — those simply never
 * match the "underneath" case.
 */
export function remapPath(p: string, oldPath: string, newPath: string): string {
  if (p === oldPath) return newPath;
  const sep = oldPath.includes("\\") ? "\\" : "/";
  if (p.startsWith(oldPath + sep)) return newPath + p.slice(oldPath.length);
  return p;
}

/**
 * True when `p` is `root` itself or located underneath it. The descendant
 * match includes the separator, so `/docs` never includes `/docs2/x.md`.
 * A trailing separator on `root` is tolerated — the top-level roots (`/`,
 * `C:\`) contain every absolute path.
 */
export function includesPath(root: string, p: string): boolean {
  if (p === root) return true;
  const sep = root.includes("\\") ? "\\" : "/";
  const prefix = /[\\/]$/.test(root) ? root : root + sep;
  return p.startsWith(prefix);
}
