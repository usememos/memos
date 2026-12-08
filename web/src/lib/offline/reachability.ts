import { Code, ConnectError } from "@connectrpc/connect";

/**
 * Whether the memos server is answering. It is judged by the server's own replies:
 * `navigator.onLine` is only trusted when it says the device is offline, because a
 * device with no route to the server still reports online.
 */
export type Reachability = "online" | "unreachable";

/**
 * A request that got no answer. `reachabilityFetch` throws it in place of fetch's own
 * error, so a caller can tell "the server did not answer" from "the server refused".
 */
export class TransportError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "The server did not answer", { cause });
    this.name = "TransportError";
  }
}

// A gateway in front of memos answers with one of these when memos itself does not.
const GATEWAY_STATUSES = new Set([502, 503, 504]);
const PROBE_PATH = "/healthz";
const PROBE_TIMEOUT_MS = 5_000;
const PROBE_MIN_DELAY_MS = 2_000;
const PROBE_MAX_DELAY_MS = 60_000;

let state: Reachability = typeof navigator !== "undefined" && navigator.onLine === false ? "unreachable" : "online";
const listeners = new Set<() => void>();
let probeTimer: ReturnType<typeof setTimeout> | undefined;
let probeDelay = PROBE_MIN_DELAY_MS;
let probing: Promise<boolean> | undefined;
// Counts every outcome a request reported, so a slow probe can tell that a newer answer
// arrived while it was waiting.
let observations = 0;

export const getReachability = (): Reachability => state;

export function subscribeReachability(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Calls `listener` each time the server goes from unreachable to answering. Returns a cleanup. */
export const onReachable = (listener: () => void): (() => void) =>
  subscribeReachability(() => {
    if (state === "online") listener();
  });

function stopProbing() {
  clearTimeout(probeTimer);
  probeTimer = undefined;
  probeDelay = PROBE_MIN_DELAY_MS;
}

function scheduleProbe() {
  clearTimeout(probeTimer);
  // Full jitter on the upper half, so many tabs do not probe in step.
  const delay = probeDelay * (0.5 + Math.random() * 0.5);
  probeTimer = setTimeout(() => {
    probeTimer = undefined;
    if (state !== "unreachable") return;
    probeDelay = Math.min(probeDelay * 2, PROBE_MAX_DELAY_MS);
    // A hidden tab waits for visibilitychange; the monitor probes then.
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      scheduleProbe();
      return;
    }
    void checkReachability().then((reachable) => {
      if (!reachable && state === "unreachable" && !probeTimer) scheduleProbe();
    });
  }, delay);
}

function setReachability(next: Reachability) {
  if (state === next) return;
  state = next;
  if (next === "online") {
    stopProbing();
  } else {
    probeDelay = PROBE_MIN_DELAY_MS;
    scheduleProbe();
  }
  for (const listener of listeners) listener();
}

/** The server answered, with a result or a refusal. */
export const reportReachable = () => {
  observations++;
  setReachability("online");
};

/** A request got no answer. */
export const reportUnreachable = () => {
  observations++;
  setReachability("unreachable");
};

// Read by name: an abort is a DOMException, which is not an Error in every environment.
const isAbort = (error: unknown) => {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "AbortError" || name === "TimeoutError";
};

/** Whether the error, or any error it was raised from, passes the test. Connect keeps a failed fetch as its error's cause. */
function inCauseChain(error: unknown, test: (candidate: unknown) => boolean): boolean {
  let current = error;
  for (let depth = 0; current && depth < 5; depth++) {
    if (test(current)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** Whether a request got no answer at all: the network failed before any reply. */
export const gotNoAnswer = (error: unknown): boolean => inCauseChain(error, (candidate) => candidate instanceof TransportError);

/**
 * Whether an error means the server did not answer, as opposed to answering with a refusal.
 * Wider than `gotNoAnswer`: the server's own "unavailable" counts too, because it is treated
 * the same way, by keeping what was being sent and trying again.
 */
export const isTransportFailure = (error: unknown): boolean =>
  inCauseChain(
    error,
    (candidate) => candidate instanceof TransportError || (candidate instanceof ConnectError && candidate.code === Code.Unavailable),
  );

/**
 * fetch that reports each outcome. A request the caller aborted says nothing about the
 * server, so it changes nothing.
 */
export const reachabilityFetch: typeof globalThis.fetch = async (input, init) => {
  let response: Response;
  try {
    response = await globalThis.fetch(input, init);
  } catch (error) {
    // The signal may come with a Request and not with `init`, and may be aborted with any reason.
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (isAbort(error) || signal?.aborted) throw error;
    reportUnreachable();
    throw new TransportError(error);
  }
  if (await isGatewayAnswer(response)) {
    reportUnreachable();
  } else {
    reportReachable();
  }
  return response;
};

/**
 * Whether a response comes from a gateway standing in for memos, not from memos. A 502 or a
 * 504 always does. A 503 may be memos' own refusal: it answers Unavailable when an AI
 * provider is down or the server is shutting down, and such an answer is a JSON error with a
 * code. Only a 503 without one is a gateway's.
 */
async function isGatewayAnswer(response: Response): Promise<boolean> {
  if (!GATEWAY_STATUSES.has(response.status)) return false;
  if (response.status !== 503) return true;
  if (!(response.headers.get("content-type") ?? "").includes("json")) return true;
  try {
    const body: unknown = await response.clone().json();
    return !(typeof body === "object" && body !== null && "code" in body);
  } catch {
    return true;
  }
}

/**
 * Asks the server whether it is there. Any reply but a gateway error counts: a proxy that
 * does not route the health path still shows that something answers. Concurrent calls
 * share one request.
 */
export function checkReachability(): Promise<boolean> {
  probing ??= (async () => {
    const since = observations;
    // A probe that failed says the server was away when it was asked. A request that got an
    // answer since then knows better, and the probe's late verdict is dropped.
    const fail = () => {
      if (observations === since) reportUnreachable();
      return state === "online";
    };
    try {
      const response = await globalThis.fetch(PROBE_PATH, {
        cache: "no-store",
        credentials: "omit",
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      if (GATEWAY_STATUSES.has(response.status)) return fail();
      reportReachable();
      return true;
    } catch {
      return fail();
    } finally {
      probing = undefined;
    }
  })();
  return probing;
}

/**
 * Probes again at the moments a connection tends to come back: the browser reports a
 * network change, or the tab is shown again. Returns a cleanup.
 */
export function startReachabilityMonitor(): () => void {
  const handleOnline = () => void checkReachability();
  const handleOffline = () => reportUnreachable();
  const handleVisibility = () => {
    if (document.visibilityState === "visible" && state === "unreachable") void checkReachability();
  };
  window.addEventListener("online", handleOnline);
  window.addEventListener("offline", handleOffline);
  document.addEventListener("visibilitychange", handleVisibility);
  if (state === "unreachable") scheduleProbe();
  return () => {
    window.removeEventListener("online", handleOnline);
    window.removeEventListener("offline", handleOffline);
    document.removeEventListener("visibilitychange", handleVisibility);
    stopProbing();
  };
}
