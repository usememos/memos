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
  getAccessToken: vi.fn(() => "token-a"),
}));

vi.mock("@/connect", () => ({ attachmentServiceClient: { batchDeleteAttachments: mocks.batchDeleteAttachments } }));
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
});
