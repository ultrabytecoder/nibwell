import { describe, expect, it } from "vitest";
import { ROW_HEIGHT, computeWindow } from "$lib/utils/virtual-list";

describe("computeWindow", () => {
  it("returns an empty window for an empty list", () => {
    expect(computeWindow(0, 400, 0)).toEqual({ start: 0, end: 0, totalHeight: 0 });
  });

  it("covers the whole short list", () => {
    const w = computeWindow(0, 400, 5);
    expect(w.start).toBe(0);
    expect(w.end).toBe(5);
    expect(w.totalHeight).toBe(5 * ROW_HEIGHT);
  });

  it("computes the visible slice with overscan for a long list", () => {
    const w = computeWindow(10 * ROW_HEIGHT, 100, 1000);
    // first visible = 10, visible count = ceil(100/28) = 4
    expect(w.start).toBe(Math.max(0, 10 - 5));
    expect(w.end).toBe(Math.min(1000, 10 + 4 + 5));
    expect(w.totalHeight).toBe(1000 * ROW_HEIGHT);
  });

  it("clamps at the end of the list", () => {
    const w = computeWindow(995 * ROW_HEIGHT, 100, 1000);
    expect(w.end).toBe(1000);
    expect(w.start).toBeLessThan(1000);
  });
});
