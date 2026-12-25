import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadWithReload } from "@/utils/lazy";

describe("loadWithReload", () => {
  const originalLocation = window.location;
  const reload = vi.fn();
  const failWith = (message: string) => loadWithReload(() => Promise.reject(new TypeError(message)));

  beforeEach(() => {
    sessionStorage.clear();
    reload.mockClear();
    Object.defineProperty(window, "location", { configurable: true, value: { reload } });
  });

  afterEach(() => {
    Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
  });

  it.each([
    ["Chrome", "Failed to fetch dynamically imported module: http://localhost/assets/Setting-old.js"],
    ["Safari", "Importing a module script failed."],
    ["Firefox", "error loading dynamically imported module: http://localhost/assets/Setting-old.js"],
  ])("reloads once when a chunk is missing in %s", async (_, message) => {
    await expect(failWith(message)).rejects.toThrow(message);
    expect(reload).toHaveBeenCalledTimes(1);

    await expect(failWith(message)).rejects.toThrow(message);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload for other errors", async () => {
    await expect(failWith("x is not a function")).rejects.toThrow();
    expect(reload).not.toHaveBeenCalled();
  });
});
