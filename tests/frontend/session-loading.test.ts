import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(async () => null),
  save: vi.fn(async () => null),
}));
vi.mock("@tauri-apps/plugin-store", () => ({
  Store: { load: vi.fn(async () => ({ get: vi.fn(async () => null), set: vi.fn() })) },
}));

import { mount, tick, unmount } from "svelte";
import { invoke } from "@tauri-apps/api/core";
import { SessionStore } from "$lib/stores/session.svelte";
import LoadingView from "./LoadingView.svelte";

const mockedInvoke = vi.mocked(invoke);
const META = { size: 11, modified: "2026-01-01T00:00:00.000Z" };

let target: HTMLDivElement;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let component: any;

beforeEach(() => {
  target = document.createElement("div");
  document.body.appendChild(target);
  mockedInvoke.mockReset();
  mockedInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === "read_file") {
      return { content: "hello world", encoding: "utf-8", metadata: META };
    }
    return undefined;
  });
});

afterEach(() => {
  unmount(component);
  target.remove();
});

describe("SessionStore loading reactivity", () => {
  it("flips the active tab from loading to content reactively", async () => {
    const session = new SessionStore();
    component = mount(LoadingView, { target, props: { session } });

    // Kick off the open; the read is async (microtask), so the tab is loading
    // until it resolves.
    const p = session.openFile("/x.md");
    await tick();
    expect(target.querySelector(".state")?.textContent).toBe("loading");

    await p; // read resolves → loading flips to false
    await tick();
    // The DOM must reflect the loaded content, not stay stuck on "loading".
    expect(target.querySelector(".state")?.textContent).toBe("hello world");
  });
});
