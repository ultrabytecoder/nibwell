/**
 * Mermaid diagram right-click context menu.
 *
 * A single module-level store (same pattern as the edit window — the editor's
 * node view is imperative DOM with no Svelte context, and both mermaid
 * surfaces feed the one <ContextMenu> rendered by +page.svelte). The menu
 * shows one item — "Show in new window" — which opens the read-only
 * full-screen child window, exactly like a left-click.
 *
 * The handler intentionally does NOT filter on button or modifiers: the
 * `contextmenu` event itself is already filtered to secondary activation by
 * the browser, and rejecting keyboard-triggered right-clicks (which fire
 * with button 0 / -1 and zero coordinates) would make the menu
 * inaccessible. Non-"ok" diagrams are simply not consumed (the caller
 * decides whether to preventDefault — see `openMermaidContextMenu`).
 */

export interface MermaidContextMenuState {
  /** Viewport coordinates for the menu. */
  x: number;
  y: number;
  /** The diagram source the menu was opened for (snapshot at open time). */
  source: string;
}

export class MermaidContextMenuStore {
  state = $state<MermaidContextMenuState | null>(null);

  open(x: number, y: number, source: string): void {
    this.state = { x, y, source };
  }

  close(): void {
    this.state = null;
  }
}

/** The app-wide diagram context menu. */
export const mermaidContextMenu = new MermaidContextMenuStore();

/**
 * Shared right-click handler for both mermaid surfaces (editor node view,
 * read-only viewer). Consumes the event (preventDefault + stopPropagation)
 * and opens the menu at the cursor — or at the diagram's top-left when the
 * event carries no coordinates (keyboard-triggered context menu).
 *
 * Returns false (leaving the event untouched — native menu intact) when the
 * source is empty; the caller decides whether to consume anything else.
 */
export function openMermaidContextMenu(
  event: MouseEvent,
  source: string,
  reference: Element | null,
): boolean {
  if (!source.trim()) return false;
  event.preventDefault();
  event.stopPropagation();
  let x = event.clientX;
  let y = event.clientY;
  if (x === 0 && y === 0) {
    const rect = reference?.getBoundingClientRect();
    if (rect) {
      x = rect.left + 4;
      y = rect.top + 4;
    }
  }
  mermaidContextMenu.open(x, y, source);
  return true;
}
