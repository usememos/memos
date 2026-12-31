import { Code } from "@connectrpc/connect";
import { onlineManager, QueryClient } from "@tanstack/react-query";
import { ERROR_REASON_MEMO_SHARE_CONFLICT, hasConnectCode, hasErrorReason } from "@/lib/error";
import { getReachability, subscribeReachability } from "@/lib/offline/reachability";
import { startViewStore } from "@/lib/offline/reading-copy";

// "Online" for queries means the memos server answers, not what the browser reports. While it
// does not, queries pause instead of failing over and over, and refetch when it answers again.
onlineManager.setEventListener((setOnline) => {
  const sync = () => setOnline(getReachability() === "online");
  sync();
  return subscribeReachability(sync);
});

// Don't retry requests whose outcome is deterministic: a rejected request (bad filter
// expression) or a denied one fails identically on every attempt.
// ResourceExhausted (HTTP 429) is also excluded so rate-limited clients don't amplify
// load with immediate retries.
// Unauthenticated is also terminal here: the auth interceptor in connect.ts already handles
// token refresh and request retry. If the interceptor still throws Unauthenticated, the
// session is truly gone and the user will be redirected to /auth. A React Query retry would
// only fire a second failed refresh attempt and a second redirect call while navigation is
// already in progress.
export const shouldRetry = (failureCount: number, error: unknown): boolean => {
  if (hasConnectCode(error, Code.InvalidArgument, Code.PermissionDenied, Code.Unauthenticated, Code.ResourceExhausted)) return false;
  // A Space audience needs the author to revoke active share links first.
  if (hasErrorReason(error, ERROR_REASON_MEMO_SHARE_CONFLICT)) return false;
  return failureCount < 1;
};

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Balanced approach: Fresh enough for collaboration, but reduces unnecessary refetches
      // Individual queries can override with shorter staleTime if needed (e.g., notifications)
      staleTime: 1000 * 30, // 30 seconds (increased from 10s for better performance)
      gcTime: 1000 * 60 * 5, // 5 minutes (formerly cacheTime)
      retry: shouldRetry,
      refetchOnWindowFocus: true, // Refetch when user returns to tab
      refetchOnReconnect: true, // Refetch when network reconnects
    },
    mutations: {
      retry: shouldRetry,
      // A write always runs, so a save made while the server is unreachable fails at once and
      // the editor keeps the draft. A paused mutation would hang the save and be lost on reload.
      networkMode: "always",
    },
  },
});

// The reading copy follows this cache: what a view fetched is kept, and a view that is
// opened again gets its last data back, with or without the server.
startViewStore(queryClient);
