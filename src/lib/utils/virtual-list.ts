/** Minimal fixed-height virtualization helper for the file tree. */

export const ROW_HEIGHT = 28;
export const OVERSCAN = 5;

export interface VirtualWindow {
  /** Index of the first visible (with overscan) row. */
  start: number;
  /** Index one past the last visible (with overscan) row. */
  end: number;
  /** Total content height in px. */
  totalHeight: number;
}

/**
 * Compute the visible window of a fixed-height list.
 * @param scrollTop current scroll offset in px
 * @param viewportHeight visible height in px
 * @param itemCount total row count
 */
export function computeWindow(
  scrollTop: number,
  viewportHeight: number,
  itemCount: number,
): VirtualWindow {
  const totalHeight = itemCount * ROW_HEIGHT;
  if (itemCount === 0) return { start: 0, end: 0, totalHeight };

  const first = Math.floor(scrollTop / ROW_HEIGHT);
  const visible = Math.ceil(viewportHeight / ROW_HEIGHT);
  const start = Math.max(0, first - OVERSCAN);
  const end = Math.min(itemCount, first + visible + OVERSCAN);
  return { start, end, totalHeight };
}
