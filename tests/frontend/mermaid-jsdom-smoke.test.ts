import { describe, expect, it } from "vitest";

/**
 * Guard: the pinned mermaid version must import cleanly under jsdom
 * (no top-level DOM access) with its core API intact. Real rendering is
 * still impossible in jsdom (no SVG layout) — see mermaid.test.ts.
 */
describe("mermaid module under jsdom", () => {
  it("imports and exposes initialize/render/parse", async () => {
    const mod = await import("mermaid");
    expect(typeof mod.default.initialize).toBe("function");
    expect(typeof mod.default.render).toBe("function");
    expect(typeof mod.default.parse).toBe("function");
  }, 30000);
});
