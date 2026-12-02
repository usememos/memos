import { BinaryReader } from "@bufbuild/protobuf/wire";
import { type Code, ConnectError } from "@connectrpc/connect";
import { gotNoAnswer } from "@/lib/offline/reachability";
import { formatFileSize } from "@/utils/format";
import { translate } from "@/utils/i18n";

/** google.rpc.ErrorInfo, the mandatory detail on every server error (AIP-193). */
export interface ErrorInfo {
  reason: string;
  domain: string;
  metadata: Record<string, string>;
}

export const ERROR_REASON_RATE_LIMITED = "RATE_LIMITED";
export const ERROR_REASON_CHALLENGE_REQUIRED = "CHALLENGE_REQUIRED";
export const ERROR_REASON_QUOTA_EXCEEDED = "QUOTA_EXCEEDED";

// Why a call to the instance's AI provider failed. The server sends the reason with an English
// message; the wording shown comes from here, so it is translated.
const AI_FAILURE_MESSAGES = {
  AI_PROVIDER_AUTH_FAILED: "error.ai-auth-failed",
  AI_MODEL_NOT_FOUND: "error.ai-model-not-found",
  AI_PROVIDER_QUOTA_EXHAUSTED: "error.ai-quota-exhausted",
  AI_PROVIDER_RATE_LIMITED: "error.ai-rate-limited",
  AI_REQUEST_REJECTED: "error.ai-request-rejected",
  AI_PROVIDER_UNREACHABLE: "error.ai-unreachable",
  AI_PROVIDER_TIMEOUT: "error.ai-timeout",
  AI_PROVIDER_REDIRECTED: "error.ai-redirected",
  AI_PROVIDER_ERROR: "error.ai-invalid-response",
  AI_INVALID_RESPONSE: "error.ai-invalid-response",
} as const;

/** A reason the server gives for a failed AI provider call. */
export type AIFailureReason = keyof typeof AI_FAILURE_MESSAGES;

const ERROR_INFO_TYPE = "google.rpc.ErrorInfo";

// The api protos never reference google.rpc, so its TypeScript schema is not
// generated; ErrorInfo is three fields, decoded here by hand.
function decodeErrorInfo(bytes: Uint8Array): ErrorInfo {
  const info: ErrorInfo = { reason: "", domain: "", metadata: {} };
  const reader = new BinaryReader(bytes);
  while (reader.pos < reader.len) {
    const [field, wireType] = reader.tag();
    switch (field) {
      case 1:
        info.reason = reader.string();
        break;
      case 2:
        info.domain = reader.string();
        break;
      case 3: {
        const entry = new BinaryReader(reader.bytes());
        let key = "";
        let value = "";
        while (entry.pos < entry.len) {
          const [entryField, entryWireType] = entry.tag();
          if (entryField === 1) key = entry.string();
          else if (entryField === 2) value = entry.string();
          else entry.skip(entryWireType, entryField);
        }
        info.metadata[key] = value;
        break;
      }
      default:
        reader.skip(wireType, field);
    }
  }
  return info;
}

/** The translated wording of a reason the server gives for a failed AI provider call, or undefined for another reason. */
export function describeAIFailureReason(reason: string): string | undefined {
  const key = AI_FAILURE_MESSAGES[reason as AIFailureReason];
  return key ? translate(key) : undefined;
}

/** Returns the ErrorInfo detail carried by a Connect error, if any. */
export function getErrorInfo(error: unknown): ErrorInfo | undefined {
  if (!(error instanceof ConnectError)) {
    return undefined;
  }
  for (const detail of error.details) {
    if ("type" in detail && detail.type === ERROR_INFO_TYPE && "value" in detail && detail.value instanceof Uint8Array) {
      try {
        return decodeErrorInfo(detail.value);
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export function hasErrorReason(error: unknown, reason: string): boolean {
  return getErrorInfo(error)?.reason === reason;
}

export function getMemoEditLockMessage(error: unknown): string | undefined {
  switch (getErrorInfo(error)?.reason) {
    case "MEMO_EDIT_LOCKED":
      return translate("memo.edit-locked");
    case "MEMO_EDIT_LOCK_LOST":
      return translate("memo.edit-lock-lost");
    default:
      return undefined;
  }
}

/** Seconds to wait before retrying a rate-limited request, or undefined. */
export function getRetryAfterSeconds(error: unknown): number | undefined {
  const info = getErrorInfo(error);
  if (info?.reason !== ERROR_REASON_RATE_LIMITED) {
    return undefined;
  }
  const seconds = Number.parseInt(info.metadata.retry_after_seconds ?? "", 10);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

/**
 * Describes a QUOTA_EXCEEDED refusal in words, or returns undefined for any
 * other error. A usage limit does not lift with time, so unlike a rate limit
 * the message says what to change instead of when to retry.
 */
export function getQuotaExceededMessage(error: unknown): string | undefined {
  const info = getErrorInfo(error);
  if (info?.reason !== ERROR_REASON_QUOTA_EXCEEDED) {
    return undefined;
  }
  return describeQuota(info.metadata.metric, Number(info.metadata.limit ?? ""), Number(info.metadata.usage ?? ""));
}

/** A usage limit in words, by the server's name for the metric. */
export function describeQuota(metric: string | undefined, limit: number, usage = 0): string {
  switch (metric) {
    case "MEMO_COUNT":
      return translate("error.quota-memo-count", { limit });
    case "STORAGE_BYTES":
      return translate("error.quota-storage", { limit: formatFileSize(limit), usage: formatFileSize(usage) });
    case "UPLOAD_BYTES":
      return translate("error.quota-upload", { limit: formatFileSize(limit) });
    case "MEMO_CONTENT_BYTES":
      return translate("error.quota-memo-content", { limit: formatFileSize(limit) });
    default:
      return translate("error.quota-generic");
  }
}

function formatWait(seconds: number): string {
  if (seconds < 60) return translate("error.wait-seconds", { count: seconds });
  const minutes = Math.ceil(seconds / 60);
  return minutes < 60
    ? translate("error.wait-minutes", { count: minutes })
    : translate("error.wait-hours", { count: Math.ceil(minutes / 60) });
}

export function hasConnectCode(error: unknown, ...codes: Code[]): error is ConnectError {
  return error instanceof ConnectError && codes.includes(error.code);
}

export function getErrorMessage(error: unknown, fallback = translate("common.unknown-error")): string {
  // The browser's own words for a request that got no answer ("Failed to fetch", "Load
  // failed") tell the user nothing. Say what happened instead.
  if (gotNoAnswer(error)) {
    return translate("offline.unreachable-description");
  }
  if (error instanceof ConnectError) {
    const retryAfter = getRetryAfterSeconds(error);
    if (retryAfter !== undefined) {
      return translate("error.too-many-requests", { wait: formatWait(retryAfter) });
    }
    if (hasErrorReason(error, ERROR_REASON_CHALLENGE_REQUIRED)) {
      return translate("error.challenge-required");
    }
    const limitMessage = getQuotaExceededMessage(error);
    if (limitMessage !== undefined) {
      return limitMessage;
    }
    const editLockMessage = getMemoEditLockMessage(error);
    if (editLockMessage) return editLockMessage;
    const aiFailure = describeAIFailureReason(getErrorInfo(error)?.reason ?? "");
    if (aiFailure) {
      return aiFailure;
    }
    return error.rawMessage || fallback;
  }

  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  if (error && typeof error === "object" && "message" in error) {
    return String(error.message);
  }

  return fallback;
}

export function handleError(
  error: unknown,
  toast: (message: string) => void,
  options?: {
    context?: string;
    fallbackMessage?: string;
    onError?: (error: unknown) => void;
  },
): void {
  const contextPrefix = options?.context ? `${options.context}: ` : "";
  const fallback = options?.fallbackMessage;

  const errorMessage = options?.context ? `${contextPrefix}${getErrorMessage(error, fallback)}` : getErrorMessage(error, fallback);

  console.error(error);
  toast(errorMessage);
  options?.onError?.(error);
}

export function isError(value: unknown): value is Error {
  return value instanceof Error;
}
