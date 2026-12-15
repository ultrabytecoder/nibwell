import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_TOASTS, ToastStore } from "$lib/stores/toast.svelte";

describe("ToastStore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("pushes toasts with incrementing ids and the given kind", () => {
    const s = new ToastStore();
    const id1 = s.info("one");
    const id2 = s.success("two");
    const id3 = s.error("three");
    expect(s.items).toEqual([
      { id: id1, kind: "info", message: "one" },
      { id: id2, kind: "success", message: "two" },
      { id: id3, kind: "error", message: "three" },
    ]);
    expect(id2).toBe(id1 + 1);
    expect(id3).toBe(id2 + 1);
  });

  it("auto-dismisses after the delay", () => {
    const s = new ToastStore();
    s.error("boom");
    expect(s.items).toHaveLength(1);
    vi.advanceTimersByTime(3999);
    expect(s.items).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(s.items).toEqual([]);
  });

  it("dismiss removes by id and is a no-op for unknown ids", () => {
    const s = new ToastStore();
    const a = s.info("a");
    s.info("b");
    s.dismiss(a);
    expect(s.items.map((t) => t.message)).toEqual(["b"]);
    s.dismiss(a); // already gone
    expect(s.items).toHaveLength(1);
    s.dismiss(999999);
    expect(s.items).toHaveLength(1);
  });

  it("keeps at most MAX_TOASTS, dropping the oldest", () => {
    const s = new ToastStore();
    for (let i = 0; i < MAX_TOASTS + 3; i++) s.info(`t${i}`);
    expect(s.items).toHaveLength(MAX_TOASTS);
    expect(s.items[0].message).toBe("t3");
    expect(s.items.at(-1)?.message).toBe(`t${MAX_TOASTS + 2}`);
  });

  it("a dismissed toast does not resurface when the timer fires", () => {
    const s = new ToastStore();
    const id = s.error("temp");
    s.dismiss(id);
    vi.advanceTimersByTime(10_000);
    expect(s.items).toEqual([]);
  });
});
