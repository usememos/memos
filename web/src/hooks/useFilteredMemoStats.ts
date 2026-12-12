import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Code } from "@connectrpc/connect";
import { useMemo } from "react";
import { type MemoTimeBasis, useView } from "@/contexts/ViewContext";
import useCurrentUser from "@/hooks/useCurrentUser";
import { useAllUserStats, useUserStats } from "@/hooks/useUserQueries";
import { hasConnectCode } from "@/lib/error";
import { mergeTagCounts } from "@/lib/tag";
import { State } from "@/types/proto/api/common_pb";
import type { UserStats } from "@/types/proto/api/user_service_pb";
import type { StatisticsData } from "@/types/statistics";

export interface FilteredMemoStats {
  statistics: StatisticsData;
  tags: Record<string, number>;
  loading: boolean;
  hasData: boolean;
  error: Error | null;
  refetch: () => Promise<unknown>;
}

export type MemoStatsContext = "home" | "collection" | "archived";

export interface UseFilteredMemoStatsOptions {
  userName?: string;
  context?: MemoStatsContext;
  enabled?: boolean;
  filter?: string;
}

const toDateString = (date: Date) =>
  `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const timestampsForBasis = (stats: UserStats, basis: MemoTimeBasis) => {
  const createdArray = stats.memoCreatedTimestamps ?? [];
  const updatedArray = stats.memoUpdatedTimestamps ?? [];
  const wantUpdated = basis === "update_time";
  const oldServerFallback = wantUpdated && updatedArray.length === 0 && createdArray.length > 0;
  if (oldServerFallback) {
    console.warn("UserStats.memo_updated_timestamps not present; falling back to memo_created_timestamps");
  }
  return wantUpdated && !oldServerFallback ? updatedArray : createdArray;
};

export const useFilteredMemoStats = (options: UseFilteredMemoStatsOptions = {}): FilteredMemoStats => {
  const { userName, context, enabled = true, filter } = options;
  const currentUser = useCurrentUser();
  const { timeBasis } = useView();

  // Legacy personal collections use backend per-user stats.
  const personal = useUserStats(userName, { enabled, filter });
  // Collection and Archived fetch grouped stats and aggregate them locally.
  // ListUserStats AND's the request filter with the server's auth filter, so
  // private memos are not included unless explicitly visible to the current user.
  const allUserStatsRequest =
    context === "collection" ? { state: State.NORMAL, filter } : context === "archived" ? { state: State.ARCHIVED, filter } : {};
  const shouldFetchAllUserStats = context === "collection" || (context === "archived" && !!currentUser?.name);
  const collection = useAllUserStats(allUserStatsRequest, {
    enabled: enabled && shouldFetchAllUserStats,
  });

  const grouped = context === "collection" || context === "archived";
  const query = grouped ? collection : personal;
  // A refused refetch leaves the last answer in the cache; it is no longer the viewer's to see.
  const refused = hasConnectCode(query.error, Code.PermissionDenied, Code.Unauthenticated);
  const allUserStats = grouped && !refused ? collection.data : undefined;
  const userStats = !grouped && !refused && userName ? personal.data : undefined;
  const data = useMemo(() => {
    const records = allUserStats ?? (userStats ? [userStats] : []);
    const activityStats: Record<string, number> = {};
    const tags = mergeTagCounts(...records.map((stats) => stats.tagCounts));
    for (const stats of records) {
      for (const timestamp of timestampsForBasis(stats, timeBasis)) {
        if (!timestamp) continue;
        const day = toDateString(timestampDate(timestamp));
        activityStats[day] = (activityStats[day] ?? 0) + 1;
      }
    }
    return { statistics: { activityStats, timeBasis }, tags };
  }, [allUserStats, userStats, timeBasis]);

  const hasData = query.data !== undefined && !refused;
  return { ...data, loading: query.isLoading, hasData, error: query.error, refetch: query.refetch };
};
