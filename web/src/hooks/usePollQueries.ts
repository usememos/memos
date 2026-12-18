import { Code, ConnectError } from "@connectrpc/connect";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { memoServiceClient } from "@/connect";
import { memoKeys } from "@/hooks/useMemoQueries";
import type { PollDefinition } from "@/lib/poll";

export const pollKeys = {
  detail: (name: string) => [...memoKeys.all, "poll", name] as const,
};

/** A poll's tally and the viewer's own choice. Readable by whoever can read the memo. */
export function useMemoPoll(name: string, enabled = true) {
  return useQuery({
    queryKey: pollKeys.detail(name),
    queryFn: () => memoServiceClient.getMemoPoll({ name }),
    enabled,
    staleTime: 30_000,
  });
}

/**
 * Replaces the viewer's vote; an empty list withdraws it. The tally shown is the server's answer.
 * The vote carries the poll as displayed, so the server refuses it when the options have changed
 * since; the memos are then reloaded, so the card shows the current options.
 */
export function useVoteMemoPoll(name: string, displayed: PollDefinition) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (optionIndexes: number[]) =>
      memoServiceClient.voteMemoPoll({
        name,
        optionIndexes,
        displayedType: displayed.type,
        displayedOptions: displayed.options,
      }),
    onSuccess: (poll) => queryClient.setQueryData(pollKeys.detail(name), poll),
    onError: (error) => {
      if (error instanceof ConnectError && error.code === Code.FailedPrecondition) {
        void queryClient.invalidateQueries({ queryKey: memoKeys.all });
      }
    },
  });
}
