import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, describe, expect, it, vi } from "vitest";
// Loads the English messages, which the wording below is read from.
import "@/i18n";
import i18n from "@/i18n";
import { handleError } from "@/lib/error";
import { TransportError } from "@/lib/offline/reachability";

describe("handleError", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await i18n.changeLanguage("en");
  });

  it("toasts the error message without the action's label", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const toast = vi.fn();

    handleError(new ConnectError("permission denied", Code.PermissionDenied), toast, { context: "Delete memo" });

    expect(toast).toHaveBeenCalledWith("permission denied");
  });

  it("keeps the action's label in the console", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new ConnectError("permission denied", Code.PermissionDenied);

    handleError(error, vi.fn(), { context: "Delete memo" });

    expect(consoleError).toHaveBeenCalledWith("Delete memo:", error);
  });

  it("logs the error alone when there is no label", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new Error("boom");
    const toast = vi.fn();

    handleError(error, toast);

    expect(consoleError).toHaveBeenCalledWith(error);
    expect(toast).toHaveBeenCalledWith("boom");
  });

  it("shows a translated message in the viewer's language with nothing in English before it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await i18n.changeLanguage("de");
    const toast = vi.fn();

    handleError(new TransportError(new TypeError("Failed to fetch")), toast, { context: "Delete memo" });

    const message = toast.mock.calls[0][0] as string;
    expect(message).toBe(i18n.t("offline.unreachable-description"));
    expect(message).not.toContain("Delete memo");
  });

  it("uses the fallback message for an error without one", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const toast = vi.fn();

    handleError(new ConnectError("", Code.Internal), toast, { context: "Delete memo", fallbackMessage: "Something went wrong" });

    expect(toast).toHaveBeenCalledWith("Something went wrong");
  });

  it("still calls onError", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onError = vi.fn();
    const error = new Error("boom");

    handleError(error, vi.fn(), { context: "Delete memo", onError });

    expect(onError).toHaveBeenCalledWith(error);
  });
});
