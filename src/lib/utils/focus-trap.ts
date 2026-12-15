/**
 * Keyboard focus trap for modal dialogs.
 *
 * `getFocusables` is a pure DOM helper (unit-testable in jsdom). `trapFocus`
 * is a Svelte action: while applied to an element, the initial focus goes
 * inside the container and Tab / Shift+Tab cycle within it, so keyboard
 * users cannot tab out of an open modal.
 */

/** Elements that participate in the keyboard focus order. */
export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/**
 * All focusable elements under `root`, in DOM (tab) order.
 *
 * Note: CSS visibility is not filtered (jsdom has no layout, so a
 * `checkVisibility()`-based filter would break under test). This is safe
 * for this app's modals because hidden content is conditionally rendered,
 * not merely `display: none`. If a modal ever contains focusable
 * `display:none` elements, add a `el.checkVisibility()` filter here.
 */
export function getFocusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    // `inert` removes a subtree from the tab order (and this trap must agree).
    (el) => !el.closest("[inert]"),
  );
}

export interface TrapFocusOptions {
  /** CSS selector (relative to the container) of the element to focus. */
  initial?: string;
}

/**
 * Svelte action: trap keyboard focus inside `node` while applied.
 *
 * - On apply: focuses `options.initial` (or the first focusable element, or
 *   the container itself) — but only if focus is not already inside.
 * - Tab on the last focusable wraps to the first; Shift+Tab on the first
 *   wraps to the last. When nothing focusable exists, Tab focuses the
 *   container itself (modals in this app carry `tabindex="-1"`).
 */
export function trapFocus(
  node: HTMLElement,
  options?: TrapFocusOptions,
): {
  destroy(): void;
} {
  function onKeyDown(e: KeyboardEvent): void {
    if (e.key !== "Tab") return;
    const focusables = getFocusables(node);
    if (focusables.length === 0) {
      e.preventDefault();
      node.focus();
      return;
    }
    const active = document.activeElement;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const outside = !node.contains(active);
    if (e.shiftKey && (active === first || outside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || outside)) {
      e.preventDefault();
      first.focus();
    }
  }

  // Initial focus (skipped when focus is already inside, e.g. a component
  // that focuses its own input on mount).
  if (!node.contains(document.activeElement)) {
    const target =
      (options?.initial ? node.querySelector<HTMLElement>(options.initial) : null) ??
      getFocusables(node)[0] ??
      node;
    target.focus();
  }

  node.addEventListener("keydown", onKeyDown);
  return {
    destroy() {
      node.removeEventListener("keydown", onKeyDown);
    },
  };
}
