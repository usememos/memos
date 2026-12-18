import { create } from "@bufbuild/protobuf";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getAccessToken } from "@/auth-state";
import { attachmentServiceClient } from "@/connect";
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

export function useBatchDeleteAttachments() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (names: string[]) => {
      // A batch of n attachments costs n of the caller's budget, so a bulk cleanup can outrun it. The
      // server refuses the batch before it deletes anything and says when to come back, so the same
      // batch is sent again then. The batches that already went through are not sent again.
      for (let attempt = 0; ; attempt++) {
        try {
          await attachmentServiceClient.batchDeleteAttachments(create(BatchDeleteAttachmentsRequestSchema, { names }));
          return names;
        } catch (error) {
          const waitSeconds = getRetryAfterSeconds(error);
          if (waitSeconds === undefined || attempt >= 2) throw error;
          // The retry belongs to the session that asked for the deletion. The token this attempt ran
          // under names that session; a different one (or none) stops the retry, and so does a
          // rotated token, which leaves the rest of the cleanup to the next run.
          const token = getAccessToken();
          if (!token) throw error;
          await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
          if (getAccessToken() !== token) throw error;
        }
      }
    },
    // The app's own rule for everything else: one more attempt for a failure that could succeed the
    // second time. A rate-limit refusal is handled inside the mutation, where the wait and the
    // session check live.
    retry: (failureCount, error) => getRetryAfterSeconds(error) === undefined && shouldRetry(failureCount, error),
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
