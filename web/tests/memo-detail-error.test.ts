import { Code, ConnectError } from "@connectrpc/connect";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import useMemoDetailError from "@/hooks/useMemoDetailError";
import { TransportError } from "@/lib/offline/reachability";
import { decodeAnchorFragment } from "@/utils/markdown-manipulation";

const mocks = vi.hoisted(() => ({ navigateTo: vi.fn(), showErrorToast: vi.fn() }));
vi.mock("@/hooks/useNavigateTo", () => ({ default: () => mocks.navigateTo }));
vi.mock("@/lib/toast", () => ({ showErrorToast: mocks.showErrorToast }));
vi.mock("@/utils/i18n", () => ({ translate: (key: string) => key, useTranslate: () => (key: string) => key }));

describe("decodeAnchorFragment", () => {
  it("decodes a percent-encoded fragment", () => {
    expect(decodeAnchorFragment("#caf%C3%A9")).toBe("café");
  });

  it("accepts a fragment without its leading #", () => {
    expect(decodeAnchorFragment("notes")).toBe("notes");
  });

  it("keeps a fragment that is not valid percent-encoding as written", () => {
    expect(decodeAnchorFragment("#50%")).toBe("50%");
    expect(decodeAnchorFragment("#100%-done")).toBe("100%-done");
  });
});

describe("useMemoDetailError", () => {
  beforeEach(() => {
    mocks.navigateTo.mockClear();
    mocks.showErrorToast.mockClear();
  });

  it("toasts a server error without its status code", () => {
    renderHook(() => useMemoDetailError({ error: new ConnectError("too many requests", Code.Internal) }));

    expect(mocks.showErrorToast).toHaveBeenCalledWith("too many requests");
  });

  it("does not toast when the server did not answer, since the page says so", () => {
    renderHook(() => useMemoDetailError({ error: new TransportError(new TypeError("Failed to fetch")) }));

    expect(mocks.showErrorToast).not.toHaveBeenCalled();
    expect(mocks.navigateTo).not.toHaveBeenCalled();
  });

  it("does not toast a transport failure wrapped in a Connect error", () => {
    const error = new ConnectError(
      "Failed to fetch",
      Code.Unknown,
      undefined,
      undefined,
      new TransportError(new TypeError("Failed to fetch")),
    );
    renderHook(() => useMemoDetailError({ error }));

    expect(mocks.showErrorToast).not.toHaveBeenCalled();
  });

  it.each([Code.NotFound, Code.PermissionDenied, Code.Unauthenticated])("sends code %s to the not-found page", (code) => {
    renderHook(() => useMemoDetailError({ error: new ConnectError("no", code) }));

    expect(mocks.navigateTo).toHaveBeenCalledWith("/404", { replace: true });
    expect(mocks.showErrorToast).not.toHaveBeenCalled();
  });

  it("toasts the message of an error that is not from the server", () => {
    renderHook(() => useMemoDetailError({ error: new Error("boom") }));

    expect(mocks.showErrorToast).toHaveBeenCalledWith("boom");
  });
});
