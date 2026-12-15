/**
 * Keyboard shortcut registry and matching.
 *
 * A shortcut is a spec string like `"Mod+S"`, `"Mod+Shift+P"`, `"Mod+,"`,
 * `"Mod+Tab"`. `Mod` means Ctrl on Windows/Linux and Cmd on macOS
 * (detected from the event, not the platform string, so it also works in
 * test environments that fake events).
 *
 * Matching is a pure function over a `KeyState`, so it is unit-testable
 * without a browser.
 */

/** Normalized state of a key event, decoupled from the DOM. */
export interface KeyState {
  /** `e.key`, lower-cased (`,` and `tab` keep their form). */
  key: string;
  /** Ctrl OR Cmd held. */
  mod: boolean;
  shift: boolean;
  alt: boolean;
}

export interface ParsedKeys {
  mod: boolean;
  shift: boolean;
  alt: boolean;
  key: string;
}

/** Build a `KeyState` from a real KeyboardEvent. */
export function fromEvent(e: KeyboardEvent): KeyState {
  return {
    key: e.key.toLowerCase(),
    mod: e.ctrlKey || e.metaKey,
    shift: e.shiftKey,
    alt: e.altKey,
  };
}

/**
 * Parse a spec like `"Mod+Shift+P"` / `"Mod+,"` / `"Mod+Tab"`.
 * Parts are matched case-insensitively; the last part is the key.
 * Returns null when the spec is malformed (no key part).
 */
export function parseKeys(spec: string): ParsedKeys | null {
  const parts = spec
    .split("+")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length < 1) return null;
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1);
  if (!key) return null;
  return {
    mod: mods.includes("mod") || mods.includes("ctrl") || mods.includes("meta"),
    shift: mods.includes("shift"),
    alt: mods.includes("alt"),
    key,
  };
}

/** Does `state` (what the user pressed) satisfy `spec` (what we want)? */
export function matches(state: KeyState, spec: string): boolean {
  const parsed = parseKeys(spec);
  if (!parsed) return false;
  return (
    state.mod === parsed.mod &&
    state.shift === parsed.shift &&
    state.alt === parsed.alt &&
    state.key === parsed.key
  );
}

/** Registry entry: a command with its shortcut and a palette label. */
export interface ShortcutDef {
  id: string;
  label: string;
  category: string;
  /** Spec string, e.g. `"Mod+S"` (also shown in the palette). */
  keys: string;
  run: () => void;
  /** Not listed in the command palette (still active as a keybinding). */
  hiddenFromPalette?: boolean;
}

/** Find the first registry entry whose spec matches the event. */
export function findShortcut(e: KeyboardEvent, defs: ShortcutDef[]): ShortcutDef | null {
  for (const d of defs) {
    if (matches(fromEvent(e), d.keys)) return d;
  }
  return null;
}
