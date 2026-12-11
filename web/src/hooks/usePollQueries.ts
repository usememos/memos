import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { memoServiceClient } from "@/connect";
import { memoKeys } from "@/hooks/useMemoQueries";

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

/** Replaces the viewer's vote; an empty list withdraws it. The tally shown is the server's answer. */
export function useVoteMemoPoll(name: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (optionIndexes: number[]) => memoServiceClient.voteMemoPoll({ name, optionIndexes }),
    onSuccess: (poll) => queryClient.setQueryData(pollKeys.detail(name), poll),
  });
}
