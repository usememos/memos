import type { UserUsage_Limits } from "@/types/proto/api/user_service_pb";

/** A size limit a memo would break, in the terms the server's own refusal uses. */
export interface SizeLimitRefusal {
  metric: "MEMO_CONTENT_BYTES" | "UPLOAD_BYTES";
  limit: number;
}

const limitOf = (value: bigint | undefined): number | undefined => {
  const limit = value === undefined ? 0 : Number(value);
  // Zero and unset both mean unlimited.
  return limit > 0 ? limit : undefined;
};

/**
 * Checks a memo's text and files against the user's size limits before it is queued.
 * The server makes the same check, but a refusal that arrives hours later, from a queue,
 * is harder to act on than one at the moment of saving. Limits the browser does not know
 * are not checked; count and storage limits can only be judged by the server.
 */
export function findSizeLimitRefusal(
  content: string,
  fileSizes: readonly number[],
  limits: UserUsage_Limits | undefined,
): SizeLimitRefusal | undefined {
  if (!limits) return undefined;
  const contentLimit = limitOf(limits.memoContentBytes);
  if (contentLimit !== undefined && new TextEncoder().encode(content).length > contentLimit) {
    return { metric: "MEMO_CONTENT_BYTES", limit: contentLimit };
  }
  const uploadLimit = limitOf(limits.uploadBytes);
  if (uploadLimit !== undefined && fileSizes.some((size) => size > uploadLimit)) {
    return { metric: "UPLOAD_BYTES", limit: uploadLimit };
  }
  return undefined;
}
