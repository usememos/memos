import { create } from "@bufbuild/protobuf";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getAccessToken } from "@/auth-state";
import { attachmentServiceClient, getRequestToken } from "@/connect";
import { userKeys } from "@/hooks/useUserQueries";
import { getRetryAfterSeconds } from "@/lib/error";
import { shouldRetry } from "@/lib/query-client";
import {
  BatchDeleteAttachmentsRequestSchema,
  type ListAttachmentsRequest,
  ListAttachmentsRequestSchema,
} from "@/types/proto/api/attachment_service_pb";

// Query keys factory
export const attachmentKeys = {
  all: ["attachments"] as const,
  lists: () => [...attachmentKeys.all, "list"] as const,
  list: (filters?: Partial<ListAttachmentsRequest>) => [...attachmentKeys.lists(), filters] as const,
  details: () => [...attachmentKeys.all, "detail"] as const,
  detail: (name: string) => [...attachmentKeys.details(), name] as const,
};

// Hook to fetch attachments
export function useAttachments() {
  return useQuery({
    queryKey: attachmentKeys.lists(),
    queryFn: async () => {
      const { attachments } = await attachmentServiceClient.listAttachments(create(ListAttachmentsRequestSchema, {}));
      return attachments;
    },
  });
}

export function useInfiniteAttachments(request: Partial<ListAttachmentsRequest> = {}, options?: { enabled?: boolean }) {
  return useInfiniteQuery({
    queryKey: attachmentKeys.list(request),
    queryFn: async ({ pageParam }) => {
      const response = await attachmentServiceClient.listAttachments(
        create(ListAttachmentsRequestSchema, {
          ...request,
          pageToken: pageParam || "",
        } as Record<string, unknown>),
      );
      return response;
    },
    initialPageParam: "",
    getNextPageParam: (lastPage) => lastPage.nextPageToken || undefined,
    staleTime: 1000 * 60,
    gcTime: 1000 * 60 * 5,
    enabled: options?.enabled ?? true,
  });
}

// A batch of n attachments costs n of the caller's budget, so a bulk cleanup can outrun it. The
// server refuses the batch before it deletes anything and says when to come back, so the same
// batch is sent again then. One cleanup sends the batch at most this many times: the batches that
// already went through are not sent again, and a cleanup that outran the budget stops.
const MAX_BATCH_DELETE_SENDS = 3;

// The delay the library's own retry waits before the next attempt.
const retryDelayMs = (failureCount: number): number => Math.min(1000 * 2 ** failureCount, 30000);

export function useBatchDeleteAttachments() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (names: string[]) => {
      // The token the request runs under names the session that asked for the deletion. It is read
      // before the request goes out, because the transport refreshes an expiring token and sends
      // the refreshed one: this is the token the request carries. A session that changes while the
      // request is pending has to be seen, and only the token the request carried can tell.
      const token = await getRequestToken();
      let sends = 0;
      let transientFailures = 0;
      // The first failure of the cleanup is the one the caller hears. A send can delete the rows
      // and then fail the storage cleanup, and everything that follows it is a consequence of that:
      // the retry's own NotFound, a refusal of the batch, a session that changed. The caller keeps
      // the failure that carries the diagnostic.
      let firstFailure: unknown;
      for (;;) {
        sends += 1;
        try {
          await attachmentServiceClient.batchDeleteAttachments(create(BatchDeleteAttachmentsRequestSchema, { names }));
          return names;
        } catch (error) {
          // A request that ran without a token belongs to no session, so there is no session the
          // batch could be sent again by.
          if (!token) throw error;
          const waitSeconds = getRetryAfterSeconds(error);
          let delayMs: number;
          if (waitSeconds === undefined) {
            // Not a refusal: the app's own rule says whether the failure is worth another attempt.
            if (!shouldRetry(transientFailures, error)) throw firstFailure ?? error;
            firstFailure = error;
            transientFailures += 1;
            delayMs = retryDelayMs(transientFailures - 1);
          } else {
            // A refusal carries the delay to come back.
            delayMs = waitSeconds * 1000;
          }
          // One budget for the whole cleanup, over every attempt: a cleanup that is refused again
          // and again stops instead of starting the count over.
          if (sends >= MAX_BATCH_DELETE_SENDS) throw firstFailure ?? error;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          // The retry belongs to the session that asked for the deletion. A different one (or
          // none) stops the retry, and so does a rotated token, which leaves the rest of the
          // cleanup to the next run.
          if (getAccessToken() !== token) throw firstFailure ?? error;
        }
      }
    },
    // The retry is done in the mutation, where the wait and the session check sit between the
    // failure and the next send, and where one budget covers every attempt.
    retry: false,
    onSuccess: (names) => {
      for (const name of names) {
        queryClient.removeQueries({ queryKey: attachmentKeys.detail(name) });
      }
    },
    // The server may have deleted rows even when it reports a storage cleanup
    // failure, so lists and storage usage refresh regardless of outcome.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: attachmentKeys.lists() });
      queryClient.invalidateQueries({ queryKey: userKeys.stats() });
    },
  });
}
