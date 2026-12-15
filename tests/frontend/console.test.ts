import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { invoke } from "@tauri-apps/api/core";
import { openConsole } from "$lib/ipc/commands";

const mockedInvoke = vi.mocked(invoke);

beforeEach(() => {
  mockedInvoke.mockReset();
  mockedInvoke.mockResolvedValue(undefined);
});

describe("openConsole (IPC wrapper)", () => {
  it("invokes open_console with the folder path as `path`", async () => {
    await openConsole("/home/me/proj");
    expect(mockedInvoke).toHaveBeenCalledWith("open_console", { path: "/home/me/proj" });
  });

  it("propagates the backend rejection (e.g. no terminal found)", async () => {
    mockedInvoke.mockRejectedValue({
      kind: "NoTerminal",
      message: "none of gnome-terminal, konsole, … are on the PATH",
    });
    await expect(openConsole("/home/me/proj")).rejects.toEqual({
      kind: "NoTerminal",
      message: "none of gnome-terminal, konsole, … are on the PATH",
    });
  });
});
