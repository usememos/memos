import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMemoEditLock } from "@/hooks/useMemoEditLock";
import { memoKeys } from "@/hooks/useMemoQueries";
import { MemoSchema } from "@/types/proto/api/memo_service_pb";

const client = vi.hoisted(() => ({
  acquireMemoEditLock: vi.fn(),
  releaseMemoEditLock: vi.fn(),
  getMemo: vi.fn(),
}));
const getAccessToken = vi.hoisted(() => vi.fn());
const showErrorToast = vi.hoisted(() => vi.fn());
vi.mock("@/auth-state", () => ({ getAccessToken }));
vi.mock("@/connect", () => ({ memoServiceClient: client }));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => ({ name: "users/editor" }) }));
vi.mock("@/lib/toast", () => ({ showErrorToast }));

const memo = create(MemoSchema, { name: "memos/shared", content: "The latest shared text" });

function mount(onClose = vi.fn()) {
  const queryClient = new QueryClient();
  return {
    ...renderHook(() => useMemoEditLock(memo.name, onClose), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    }),
    queryClient,
    onClose,
  };
}

describe("useMemoEditLock", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    sessionStorage.clear();
    client.acquireMemoEditLock.mockResolvedValue({ expiresInSeconds: 90 });
    client.releaseMemoEditLock.mockResolvedValue({});
    client.getMemo.mockResolvedValue(memo);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("refreshes the memo after claiming the lock, renews, and releases the same session on close", async () => {
    const { result, queryClient, unmount } = mount();
    expect(result.current).toBeUndefined();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const sessionId = result.current?.sessionId;
    expect(sessionId).toEqual(expect.any(String));
    expect(queryClient.getQueryData(memoKeys.detail(memo.name))).toEqual(memo);

    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(client.acquireMemoEditLock.mock.calls.map(([request]) => request)).toEqual([
      { name: memo.name, sessionId, renew: false },
      { name: memo.name, sessionId, renew: true },
    ]);
    expect(client.getMemo).toHaveBeenCalledOnce();

    unmount();
    expect(client.releaseMemoEditLock).toHaveBeenCalledWith({ name: memo.name, sessionId }, expect.anything());
  });

  it("reports the contention and closes without granting the editor access", async () => {
    client.acquireMemoEditLock.mockRejectedValue(new ConnectError("This memo is being edited in another session.", Code.Aborted));
    const { result, onClose } = mount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(result.current).toBeUndefined();
    expect(showErrorToast).toHaveBeenCalledWith("This memo is being edited in another session.");
    expect(onClose).toHaveBeenCalledOnce();
    expect(client.getMemo).not.toHaveBeenCalled();
  });

  it("releases the same session again if acquisition fails after the editor closes", async () => {
    const acquiring = Promise.withResolvers();
    client.acquireMemoEditLock.mockReturnValueOnce(acquiring.promise);
    const { onClose, unmount } = mount();
    const [{ name, sessionId }] = client.acquireMemoEditLock.mock.calls[0];
    const request = { name, sessionId };

    unmount();
    expect(client.releaseMemoEditLock).toHaveBeenCalledExactlyOnceWith(request, expect.anything());

    await act(async () => acquiring.reject(new ConnectError("The acquisition response was lost.", Code.Unavailable)));

    expect(client.releaseMemoEditLock).toHaveBeenCalledTimes(2);
    expect(client.releaseMemoEditLock).toHaveBeenLastCalledWith(request, expect.anything());
    expect(onClose).not.toHaveBeenCalled();
    expect(showErrorToast).not.toHaveBeenCalled();
  });

  it("releases the lock on page unload and lets a page kept in the back-forward cache retain it", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    getAccessToken.mockReturnValue("signed-in");
    const { result, unmount } = mount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const sessionId = result.current?.sessionId;
    expect(sessionId).toEqual(expect.any(String));

    act(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    expect(fetch).not.toHaveBeenCalled();
    expect(result.current?.validating).toBe(true);

    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`/api/${memo.name}:releaseEditLock`, {
      method: "POST",
      keepalive: true,
      headers: { Authorization: "Bearer signed-in", "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId }),
    });

    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(client.acquireMemoEditLock).toHaveBeenCalledOnce();
    unmount();
    expect(client.releaseMemoEditLock).not.toHaveBeenCalled();
  });

  it.each(["still held", "expired"])("rechecks a lock that is %s before resuming the editor after Back", async (outcome) => {
    const { result, onClose } = mount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const sessionId = result.current?.sessionId;
    expect(sessionId).toEqual(expect.any(String));

    act(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    await act(async () => vi.advanceTimersByTimeAsync(100_000));
    expect(client.acquireMemoEditLock).toHaveBeenCalledOnce();
    const renewal = Promise.withResolvers();
    client.acquireMemoEditLock.mockReturnValueOnce(renewal.promise);

    act(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    expect(client.acquireMemoEditLock).toHaveBeenLastCalledWith({ name: memo.name, sessionId, renew: true }, expect.anything());
    expect(result.current?.validating).toBe(true);
    expect(client.getMemo).toHaveBeenCalledOnce();

    if (outcome === "still held") {
      await act(async () => renewal.resolve({ expiresInSeconds: 90 }));
      expect(result.current).toMatchObject({ sessionId, memo });
      expect(result.current?.validating).toBeFalsy();
      expect(onClose).not.toHaveBeenCalled();
    } else {
      await act(async () => renewal.reject(new ConnectError("The edit lock expired.", Code.Aborted)));
      expect(result.current).toBeUndefined();
      expect(onClose).toHaveBeenCalledOnce();
      expect(showErrorToast).toHaveBeenCalledWith("The edit lock expired.");
    }
  });

  it("finishes releasing the previous page's lock before acquiring a new one after reload", async () => {
    const previous = mount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const previousSessionId = previous.result.current?.sessionId;
    expect(previousSessionId).toEqual(expect.any(String));

    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    previous.unmount();

    const released = Promise.withResolvers();
    client.releaseMemoEditLock.mockReturnValueOnce(released.promise);
    const next = mount();
    expect(client.releaseMemoEditLock).toHaveBeenCalledExactlyOnceWith(
      { name: memo.name, sessionId: previousSessionId },
      expect.anything(),
    );
    expect(client.acquireMemoEditLock).toHaveBeenCalledOnce();

    await act(async () => {
      released.resolve({});
    });
    expect(client.acquireMemoEditLock).toHaveBeenCalledTimes(2);
    expect(next.result.current?.sessionId).toEqual(expect.any(String));
    expect(next.result.current?.sessionId).not.toBe(previousSessionId);
  });
});
