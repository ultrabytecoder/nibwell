/**
 * File-kind classification for the tab model.
 *
 * Policy: optimistic. Markdown paths are recognized by extension; everything
 * else is treated as plain text and *attempted* to be read. If the backend
 * rejects the file (binary or non-UTF-8, `NotText`/`Encoding`), the session
 * store downgrades the tab to "unsupported" at load time.
 */

export type FileKind = "markdown" | "text" | "unsupported";

const MARKDOWN_RE = /\.(md|markdown|mdown|mkd)$/i;

/** True when the path has a Markdown extension. */
export function isMarkdownPath(path: string): boolean {
  return MARKDOWN_RE.test(path);
}

/**
 * Classify a file path. Never returns "unsupported" — that state is only
 * reached after a failed read (see SessionStore.loadTab).
 */
export function classifyFile(path: string): FileKind {
  return isMarkdownPath(path) ? "markdown" : "text";
}

/**
 * Extensions offered in the file dialogs ("Text" filter). Convenience only —
 * the classification itself is extension-agnostic (see `classifyFile`).
 */
export const TEXT_DIALOG_EXTENSIONS = [
  "txt",
  "sh",
  "bash",
  "zsh",
  "fish",
  "py",
  "rb",
  "js",
  "ts",
  "jsx",
  "tsx",
  "json",
  "yml",
  "yaml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "config",
  "xml",
  "html",
  "htm",
  "css",
  "scss",
  "less",
  "csv",
  "tsv",
  "log",
  "rs",
  "go",
  "java",
  "c",
  "cpp",
  "cc",
  "h",
  "hpp",
  "sql",
  "env",
  "vim",
  "lua",
  "php",
];
