import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { createConnectTransport } from "@connectrpc/connect-web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkReachability,
  getReachability,
  isTransportFailure,
  reachabilityFetch,
  reportReachable,
  reportUnreachable,
  subscribeReachability,
  TransportError,
} from "@/lib/offline/reachability";
import { AuthService } from "@/types/proto/api/auth_service_pb";

const stubFetch = (implementation: () => Promise<Response>) => {
  const fetchMock = vi.fn(implementation);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

describe("reachability", () => {
  beforeEach(() => {
    // Reaching the server also stops any probe a previous test left scheduled.
    reportReachable();
  });

  afterEach(() => {
    reportReachable();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("treats any reply, even a refusal, as the server being there", async () => {
    reportUnreachable();
    stubFetch(async () => new Response(null, { status: 401 }));

    const response = await reachabilityFetch("/memos.api.AuthService/GetCurrentUser");

    expect(response.status).toBe(401);
    expect(getReachability()).toBe("online");
  });

  it("marks the server unreachable when a request gets no answer", async () => {
    stubFetch(async () => {
      throw new TypeError("Failed to fetch");
    });

    const error = await reachabilityFetch("/memos.api.MemoService/ListMemos").catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(TransportError);
    expect(isTransportFailure(error)).toBe(true);
    expect(getReachability()).toBe("unreachable");
  });

  it("marks the server unreachable when a gateway answers for it", async () => {
    stubFetch(async () => new Response(null, { status: 502 }));

    await reachabilityFetch("/memos.api.MemoService/ListMemos");

    expect(getReachability()).toBe("unreachable");
  });

  it("takes a 503 that memos itself answers as an answer, not as a dead gateway", async () => {
    // What the server sends when an AI provider is down: Unavailable, as a Connect error.
    stubFetch(
      async () =>
        new Response(JSON.stringify({ code: "unavailable", message: "the provider reported a server error" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
    );

    const response = await reachabilityFetch("/memos.api.AIService/SuggestTags");

    expect(response.status).toBe(503);
    // The body is still there for the caller to read.
    expect(((await response.json()) as { code: string }).code).toBe("unavailable");
    expect(getReachability()).toBe("online");
  });

  it("takes a 503 without an error code as a gateway's", async () => {
    stubFetch(async () => new Response("<html>Service Unavailable</html>", { status: 503, headers: { "content-type": "text/html" } }));
    await reachabilityFetch("/memos.api.MemoService/ListMemos");
    expect(getReachability()).toBe("unreachable");

    reportReachable();
    stubFetch(
      async () =>
        new Response(JSON.stringify({ message: "no healthy upstream" }), { status: 503, headers: { "content-type": "application/json" } }),
    );
    await reachabilityFetch("/memos.api.MemoService/ListMemos");
    expect(getReachability()).toBe("unreachable");
  });

  it("learns nothing from a request the caller aborted", async () => {
    const abort = new DOMException("The operation was aborted.", "AbortError");
    stubFetch(async () => {
      throw abort;
    });

    const error = await reachabilityFetch("/api/sse").catch((reason: unknown) => reason);

    expect(error).toBe(abort);
    expect(getReachability()).toBe("online");
  });

  it("recognises a failed request after Connect has wrapped it", async () => {
    stubFetch(async () => {
      throw new TypeError("Failed to fetch");
    });
    const client = createClient(AuthService, createConnectTransport({ baseUrl: "http://localhost", fetch: reachabilityFetch }));

    const error = await client.getCurrentUser({}).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ConnectError);
    expect(isTransportFailure(error)).toBe(true);
  });

  it("does not mistake a refusal for a failed request", () => {
    expect(isTransportFailure(new ConnectError("no session", Code.Unauthenticated))).toBe(false);
    expect(isTransportFailure(new ConnectError("denied", Code.PermissionDenied))).toBe(false);
    expect(isTransportFailure(new Error("boom"))).toBe(false);
    // What Connect reports for a gateway's 502, 503 or 504.
    expect(isTransportFailure(new ConnectError("bad gateway", Code.Unavailable))).toBe(true);
  });

  it("notifies listeners only when the state changes", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeReachability(listener);

    reportReachable();
    reportUnreachable();
    reportUnreachable();
    reportReachable();
    unsubscribe();
    reportUnreachable();

    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("learns nothing from a request whose own Request was aborted, whatever the reason", async () => {
    const controller = new AbortController();
    const request = new Request("http://localhost/api/sse", { signal: controller.signal });
    const reason = new Error("cancelled");
    controller.abort(reason);
    stubFetch(async () => {
      throw reason;
    });

    const error = await reachabilityFetch(request).catch((thrown: unknown) => thrown);

    expect(error).toBe(reason);
    expect(getReachability()).toBe("online");
  });

  it("drops a probe's late verdict when a request was answered while it waited", async () => {
    reportUnreachable();
    let failProbe: () => void = () => undefined;
    stubFetch(
      () =>
        new Promise<Response>((_resolve, reject) => {
          failProbe = () => reject(new DOMException("timed out", "TimeoutError"));
        }),
    );
    const probing = checkReachability();
    // The probe is still waiting when an ordinary request gets its answer.
    reportReachable();
    failProbe();

    expect(await probing).toBe(true);
    expect(getReachability()).toBe("online");
  });

  it("counts any reply to the probe but a gateway error", async () => {
    stubFetch(async () => new Response(null, { status: 404 }));
    reportUnreachable();
    expect(await checkReachability()).toBe(true);
    expect(getReachability()).toBe("online");

    stubFetch(async () => new Response("Database unavailable.", { status: 503 }));
    expect(await checkReachability()).toBe(false);
    expect(getReachability()).toBe("unreachable");
  });

  it("probes with a growing delay until the server answers", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(1);
    let serverUp = false;
    const fetchMock = stubFetch(async () => {
      if (!serverUp) throw new TypeError("Failed to fetch");
      return new Response("Service ready.", { status: 200 });
    });

    reportUnreachable();
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenLastCalledWith("/healthz", expect.objectContaining({ cache: "no-store" }));

    // The second probe waits twice as long.
    await vi.advanceTimersByTimeAsync(3_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    serverUp = true;
    await vi.advanceTimersByTimeAsync(8_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(getReachability()).toBe("online");

    // Reachable again: no further probes.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
