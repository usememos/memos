import { useSyncExternalStore } from "react";
import { getReachability, type Reachability, subscribeReachability } from "@/lib/offline/reachability";

/** Whether the memos server is answering. Re-renders when that changes. */
export function useReachability(): Reachability {
  return useSyncExternalStore(subscribeReachability, getReachability, getReachability);
}
