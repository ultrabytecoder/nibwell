/**
 * Mermaid rendering layer shared by the TipTap node view (editor) and the
 * read-only viewer.
 *
 * - Lazy-loads the `mermaid` chunk (off the startup path).
 * - Renders diagram source to an SVG string (async).
 * - Follows the app theme: the settings store — the only writer of
 *   `<html data-theme>` — calls `setAppTheme()`, which marks the theme
 *   stale and notifies subscribers so rendered diagrams re-render.
 *
 * The document always keeps the raw mermaid source (byte-stable
 * round-trip); only the string handed to `mermaid.render` is cleaned
 * (`stripMermaidDirectives`) — same principle as `normalizeMathLatex`.
 */

import type { MermaidConfig } from "mermaid";

type MermaidModule = typeof import("mermaid");

export type AppTheme = "light" | "dark";

let mermaid: MermaidModule["default"] | null = null;
let initialized = false;
let currentTheme: AppTheme = "light";
let idCounter = 0;

const themeSubscribers = new Set<() => void>();

/**
 * Canonical source form: empty, or ending with exactly one newline.
 *
 * markdown-it fence content already arrives in this form (verified: the
 * fence rule captures the body with `keepLastLF=true`), so this is a
 * no-op on parse. It exists for the entry points where the user supplies
 * text (insert command, edit dialog), and defensively in the serializer.
 */
export function normalizeMermaidSource(source: string): string {
  if (source === "") return "";
  return source.replace(/\n+$/, "") + "\n";
}

/**
 * Strip `%%{...}%%` directives (e.g. `%%{init: {'theme': 'dark'}}%%`).
 *
 * These can override global config — including `securityLevel` — so they
 * are removed before rendering. The match is line-based and greedy so
 * nested-brace configs (`%%{init: {'themeVariables': {...}}}%%`) are
 * removed whole; a non-greedy `[^}]*` match would stop at the first `}`
 * and let the override through. Plain `%%` comments are not directives
 * and are left alone.
 *
 * Applied at render time only; the document keeps the raw source.
 */
export function stripMermaidDirectives(source: string): string {
  return source.replace(/%%\{.*\}%%/g, "");
}

/**
 * Encode/decode the diagram source for the read-only viewer's placeholder
 * attribute.
 *
 * DOMPurify (SAFE_FOR_XML, on by default) strips any attribute whose value
 * contains `-->`, `--!>` or `]>` (XML mutation-XSS guard) — and mermaid
 * sources are full of `-->`. Base64 (alphabet `A-Za-z0-9+/=`) contains
 * none of those, so the encoded form always survives sanitization. The
 * editor path (markdown-it → ProseMirror DOMParser, no XML guard) keeps
 * the raw source and does not use these.
 */
export function encodeMermaidSource(source: string): string {
  const bytes = new TextEncoder().encode(source);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/** Inverse of `encodeMermaidSource`; falls back to the raw value. */
export function decodeMermaidSource(encoded: string): string {
  try {
    const bin = atob(encoded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return encoded;
  }
}

/** Effective theme right now (read from the document attribute). */
export function getEffectiveTheme(): AppTheme {
  return typeof document !== "undefined" && document.documentElement.dataset.theme === "dark"
    ? "dark"
    : "light";
}

function mermaidInit(theme: AppTheme): MermaidConfig {
  return {
    startOnLoad: false,
    // Hardcoded on purpose: user content must never loosen sanitization.
    securityLevel: "strict",
    theme: theme === "dark" ? "dark" : "default",
    fontFamily: "ui-sans-serif, system-ui, sans-serif",
  };
}

async function ensureMermaid(theme: AppTheme): Promise<MermaidModule["default"]> {
  if (!mermaid) {
    mermaid = (await import("mermaid")).default;
  }
  if (!initialized || theme !== currentTheme) {
    mermaid.initialize(mermaidInit(theme));
    currentTheme = theme;
    initialized = true;
  }
  return mermaid;
}

/**
 * Render mermaid source to an SVG string.
 *
 * Rejects on invalid source (the caller shows the error state). Resolves
 * to `""` for blank/empty source (the caller shows an empty state) —
 * mermaid.render cannot be called with an empty diagram.
 */
export async function renderMermaid(source: string, theme: AppTheme): Promise<string> {
  const clean = stripMermaidDirectives(normalizeMermaidSource(source)).trim();
  if (clean === "") return "";
  const m = await ensureMermaid(theme);
  // Unique id per call: mermaid.render reuses an existing element with the
  // same id, so a fixed id would corrupt subsequent renders (documented
  // collision bug).
  const id = `nibwell-mermaid-${++idCounter}`;
  const { svg } = await m.render(id, clean);
  return svg;
}

/**
 * Theme-change entry point. Called by the settings store (the only writer
 * of `data-theme`). Defers `initialize()` until the next render (the
 * module may not be loaded yet) and notifies subscribers to re-render.
 */
export function setAppTheme(theme: AppTheme): void {
  if (theme === currentTheme && initialized) return;
  currentTheme = theme;
  initialized = false;
  themeSubscribers.forEach((fn) => fn());
}

/** Subscribe to theme changes; returns an unsubscribe function. */
export function subscribeToTheme(fn: () => void): () => void {
  themeSubscribers.add(fn);
  return () => {
    themeSubscribers.delete(fn);
  };
}
