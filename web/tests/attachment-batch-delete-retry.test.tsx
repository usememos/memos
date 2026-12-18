import { BinaryWriter } from "@bufbuild/protobuf/wire";
import { Code, ConnectError } from "@connectrpc/connect";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBatchDeleteAttachments } from "@/hooks/useAttachmentQueries";
import { ERROR_REASON_RATE_LIMITED } from "@/lib/error";

const mocks = vi.hoisted(() => ({
  batchDeleteAttachments: vi.fn(),
  getAccessToken: vi.fn((): string | null => "token-a"),
  getRequestToken: vi.fn(async (): Promise<string | null> => "token-a"),
}));

vi.mock("@/connect", () => ({
  attachmentServiceClient: { batchDeleteAttachments: mocks.batchDeleteAttachments },
  getRequestToken: mocks.getRequestToken,
}));
vi.mock("@/auth-state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/auth-state")>()),
  getAccessToken: mocks.getAccessToken,
}));

function encodeErrorInfo(reason: string, domain: string, metadata: Record<string, string>): Uint8Array {
  const writer = new BinaryWriter();
  writer.tag(1, 2).string(reason);
  writer.tag(2, 2).string(domain);
  for (const [key, value] of Object.entries(metadata)) {
    const entry = new BinaryWriter();
    entry.tag(1, 2).string(key);
    entry.tag(2, 2).string(value);
    writer.tag(3, 2).bytes(entry.finish());
  }
  return writer.finish();
}

// The refusal the server sends when a batch costs more than the caller's budget: the code, the
// reason, and the delay to come back.
function rateLimitError(retryAfterSeconds: string): ConnectError {
  const error = new ConnectError("too many requests, try again later", Code.ResourceExhausted);
  error.details.push({
    type: "google.rpc.ErrorInfo",
    value: encodeErrorInfo(ERROR_REASON_RATE_LIMITED, "memos.api", {
      scope: "authenticated",
      retry_after_seconds: retryAfterSeconds,
    }),
  });
  return error;
}

const wrapper = ({ children }: PropsWithChildren) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>{children}</QueryClientProvider>
);

describe("useBatchDeleteAttachments", () => {
  beforeEach(() => {
    mocks.batchDeleteAttachments.mockReset();
    mocks.getAccessToken.mockReset();
    mocks.getAccessToken.mockReturnValue("token-a");
    mocks.getRequestToken.mockReset();
    mocks.getRequestToken.mockResolvedValue("token-a");
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends the refused batch again after the delay the server asked for", async () => {
    mocks.batchDeleteAttachments.mockRejectedValueOnce(rateLimitError("2")).mockResolvedValueOnce({});

    const { result } = renderHook(() => useBatchDeleteAttachments(), { wrapper });

    let settled: unknown;
    await act(async () => {
      const run = result.current.mutateAsync(["attachments/one.txt"]).then(
        (value) => {
          settled = { ok: true, value };
        },
        (error: unknown) => {
          settled = { ok: false, error };
        },
      );
      await vi.advanceTimersByTimeAsync(2000);
      await run;
    });

    expect(mocks.batchDeleteAttachments).toHaveBeenCalledTimes(2);
    expect(settled).toEqual({ ok: true, value: ["attachments/one.txt"] });
  });

  it("does not send the batch again when the session changed while it waited", async () => {
    mocks.batchDeleteAttachments.mockRejectedValueOnce(rateLimitError("2"));

    const { result } = renderHook(() => useBatchDeleteAttachments(), { wrapper });

    let settled: unknown;
    await act(async () => {
      const run = result.current.mutateAsync(["attachments/one.txt"]).then(
        (value) => {
          settled = { ok: true, value };
        },
        (error: unknown) => {
          settled = { ok: false, error };
        },
      );
      // The refusal arrives and the wait for the server's delay begins.
      await vi.advanceTimersByTimeAsync(1000);
      // Another account signs in on the same browser while the refusal is being waited out.
      mocks.getAccessToken.mockReturnValue("token-b");
      await vi.advanceTimersByTimeAsync(1000);
      await run;
    });

    expect(mocks.batchDeleteAttachments).toHaveBeenCalledTimes(1);
    expect(settled).toMatchObject({ ok: false });
  });

  it("does not send the batch again when the session changed while the request was pending", async () => {
    mocks.batchDeleteAttachments.mockImplementationOnce(async () => {
      // Another account signs in on the same browser while the request is still in flight, so the
      // token the request carried names a session that is already gone when the refusal arrives.
      mocks.getAccessToken.mockReturnValue("token-b");
      throw rateLimitError("2");
    });

    const { result } = renderHook(() => useBatchDeleteAttachments(), { wrapper });

    let settled: unknown;
    await act(async () => {
      const run = result.current.mutateAsync(["attachments/one.txt"]).then(
        (value) => {
          settled = { ok: true, value };
        },
        (error: unknown) => {
          settled = { ok: false, error };
        },
      );
      await vi.advanceTimersByTimeAsync(5000);
      await run;
    });

    expect(mocks.batchDeleteAttachments).toHaveBeenCalledTimes(1);
    expect(settled).toMatchObject({ ok: false });
  });

  it("does not send the batch again when the session changed while a failure was waited out", async () => {
    // A failure that is not a refusal is retried by the app's own rule, and that retry waits too:
    // the session check covers that path as well.
    mocks.batchDeleteAttachments.mockRejectedValueOnce(new ConnectError("service unavailable", Code.Unavailable));

    const { result } = renderHook(() => useBatchDeleteAttachments(), { wrapper });

    let settled: unknown;
    await act(async () => {
      const run = result.current.mutateAsync(["attachments/one.txt"]).then(
        (value) => {
          settled = { ok: true, value };
        },
        (error: unknown) => {
          settled = { ok: false, error };
        },
      );
      // The failure arrives and the wait before the next attempt begins.
      await vi.advanceTimersByTimeAsync(500);
      // Another account signs in on the same browser while the failure is being waited out.
      mocks.getAccessToken.mockReturnValue("token-b");
      await vi.advanceTimersByTimeAsync(500);
      await run;
    });

    expect(mocks.batchDeleteAttachments).toHaveBeenCalledTimes(1);
    expect(settled).toMatchObject({ ok: false });
  });

  it("retries a failure that could succeed the second time", async () => {
    mocks.batchDeleteAttachments.mockRejectedValueOnce(new ConnectError("service unavailable", Code.Unavailable)).mockResolvedValueOnce({});

    const { result } = renderHook(() => useBatchDeleteAttachments(), { wrapper });

    let settled: unknown;
    await act(async () => {
      const run = result.current.mutateAsync(["attachments/one.txt"]).then(
        (value) => {
          settled = { ok: true, value };
        },
        (error: unknown) => {
          settled = { ok: false, error };
        },
      );
      await vi.advanceTimersByTimeAsync(2000);
      await run;
    });

    expect(mocks.batchDeleteAttachments).toHaveBeenCalledTimes(2);
    expect(settled).toEqual({ ok: true, value: ["attachments/one.txt"] });
  });

  it("reports the first failure when the retry finds the batch already gone", async () => {
    // The first send deleted the rows and then failed storage cleanup. The retry meets the
    // NotFound of the rows that are already gone, and the caller still hears about the cleanup
    // failure, which is the error that carries the diagnostic.
    const cleanupError = new ConnectError("attachments were deleted but storage cleanup failed", Code.Internal);
    mocks.batchDeleteAttachments
      .mockRejectedValueOnce(cleanupError)
      .mockRejectedValueOnce(new ConnectError("attachment not found", Code.NotFound));

    const { result } = renderHook(() => useBatchDeleteAttachments(), { wrapper });

    let settled: unknown;
    await act(async () => {
      const run = result.current.mutateAsync(["attachments/one.txt"]).then(
        (value) => {
          settled = { ok: true, value };
        },
        (error: unknown) => {
          settled = { ok: false, error };
        },
      );
      await vi.advanceTimersByTimeAsync(2000);
      await run;
    });

    expect(mocks.batchDeleteAttachments).toHaveBeenCalledTimes(2);
    expect(settled).toEqual({ ok: false, error: cleanupError });
  });

  it("reports the first failure when a refusal ends the retry", async () => {
    // The first send deleted the rows and then failed the storage cleanup. The server refuses the
    // retries, and the refusal must not hide the cleanup failure: the rows are gone, so the batch
    // can never clean up their storage.
    const cleanupError = new ConnectError("attachments were deleted but storage cleanup failed", Code.Internal);
    mocks.batchDeleteAttachments
      .mockRejectedValueOnce(cleanupError)
      .mockRejectedValueOnce(rateLimitError("2"))
      .mockRejectedValueOnce(rateLimitError("2"));

    const { result } = renderHook(() => useBatchDeleteAttachments(), { wrapper });

    let settled: unknown;
    await act(async () => {
      const run = result.current.mutateAsync(["attachments/one.txt"]).then(
        (value) => {
          settled = { ok: true, value };
        },
        (error: unknown) => {
          settled = { ok: false, error };
        },
      );
      await vi.advanceTimersByTimeAsync(3000);
      await run;
    });

    expect(mocks.batchDeleteAttachments).toHaveBeenCalledTimes(3);
    expect(settled).toEqual({ ok: false, error: cleanupError });
  });

  it("does not send the batch again when the request carried no token", async () => {
    // No token means no session: there is no session the batch could be sent again by.
    mocks.getRequestToken.mockResolvedValue(null);
    mocks.getAccessToken.mockReturnValue(null);
    mocks.batchDeleteAttachments.mockRejectedValue(new ConnectError("service unavailable", Code.Unavailable));

    const { result } = renderHook(() => useBatchDeleteAttachments(), { wrapper });

    let settled: unknown;
    await act(async () => {
      const run = result.current.mutateAsync(["attachments/one.txt"]).then(
        (value) => {
          settled = { ok: true, value };
        },
        (error: unknown) => {
          settled = { ok: false, error };
        },
      );
      await vi.advanceTimersByTimeAsync(5000);
      await run;
    });

    expect(mocks.batchDeleteAttachments).toHaveBeenCalledTimes(1);
    expect(settled).toMatchObject({ ok: false });
  });

  it("gives up after three attempts and leaves the rest of the cleanup to the next run", async () => {
    mocks.batchDeleteAttachments.mockRejectedValue(rateLimitError("1"));

    const { result } = renderHook(() => useBatchDeleteAttachments(), { wrapper });

    let settled: unknown;
    await act(async () => {
      const run = result.current.mutateAsync(["attachments/one.txt"]).then(
        (value) => {
          settled = { ok: true, value };
        },
        (error: unknown) => {
          settled = { ok: false, error };
        },
      );
      await vi.advanceTimersByTimeAsync(10_000);
      await run;
    });

    expect(mocks.batchDeleteAttachments).toHaveBeenCalledTimes(3);
    expect(settled).toMatchObject({ ok: false });
  });

  it("keeps one budget for the cleanup when a refusal is followed by another failure", async () => {
    // Two refusals and then a failure of another kind: the budget of the cleanup covers every
    // attempt, so the count does not start over when the failure changes.
    mocks.batchDeleteAttachments
      .mockRejectedValueOnce(rateLimitError("1"))
      .mockRejectedValueOnce(rateLimitError("1"))
      .mockRejectedValueOnce(new ConnectError("service unavailable", Code.Unavailable));

    const { result } = renderHook(() => useBatchDeleteAttachments(), { wrapper });

    let settled: unknown;
    await act(async () => {
      const run = result.current.mutateAsync(["attachments/one.txt"]).then(
        (value) => {
          settled = { ok: true, value };
        },
        (error: unknown) => {
          settled = { ok: false, error };
        },
      );
      await vi.advanceTimersByTimeAsync(10_000);
      await run;
    });

    expect(mocks.batchDeleteAttachments).toHaveBeenCalledTimes(3);
    expect(settled).toMatchObject({ ok: false });
  });
});
