import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { applyCreatedMemo, memoKeys } from "@/hooks/useMemoQueries";
import { useReachability } from "@/hooks/useReachability";
import { userKeys, userUsageQueryOptions } from "@/hooks/useUserQueries";
import { uploadWithSpec } from "@/lib/attachment-upload";
import { getErrorMessage } from "@/lib/error";
import {
  discardOutboxRecord,
  getOutboxItems,
  isOutboxAvailable,
  loadOutbox,
  memoNameOf,
  type OutboxItem,
  retryOutboxRecord,
  setOutboxUser,
  subscribeOutbox,
  subscribeOutboxElsewhere,
} from "@/lib/offline/outbox";
import { requestOutboxDrain, startOutboxDrain } from "@/lib/offline/outbox-drain";
import { getReachability, subscribeReachability } from "@/lib/offline/reachability";
import { showErrorToast, toast } from "@/lib/toast";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import { translate } from "@/utils/i18n";

/** The current user's unsent memos, oldest first. */
export function useOutboxItems(): OutboxItem[] {
  return useSyncExternalStore(subscribeOutbox, getOutboxItems, getOutboxItems);
}

/** The outbox item behind a memo that has not been sent yet, or undefined for any other memo. */
export function usePendingMemo(name: string): OutboxItem | undefined {
  const getSnapshot = useCallback(() => getOutboxItems().find((item) => item.memo.name === name), [name]);
  return useSyncExternalStore(subscribeOutbox, getSnapshot, getSnapshot);
}

const NO_COMMENTS: Memo[] = [];

/** The current user's unsent comments on one memo, oldest first. */
export function usePendingComments(parent: string | undefined): Memo[] {
  const items = useOutboxItems();
  return useMemo(() => {
    const comments = parent ? items.filter((item) => item.memo.parent === parent).map((item) => item.memo) : NO_COMMENTS;
    return comments.length > 0 ? comments : NO_COMMENTS;
  }, [items, parent]);
}

/**
 * A memo saved while the server answers is in the outbox for a moment on its way there.
 * Saying "waiting to sync" for that moment would flash on every save, so a memo only counts
 * as waiting once it has been there this long, or at once while the server is unreachable.
 */
const SETTLE_MS = 1500;

/** True once `since` is at least SETTLE_MS in the past. Re-renders when that moment comes. */
function useSettled(since: number | undefined): boolean {
  const [, tick] = useState(0);
  const remaining = since === undefined ? undefined : since + SETTLE_MS - Date.now();
  useEffect(() => {
    if (remaining === undefined || remaining <= 0) return;
    const timer = setTimeout(() => tick((value) => value + 1), remaining);
    return () => clearTimeout(timer);
  }, [remaining]);
  return remaining !== undefined && remaining <= 0;
}

/** Whether a memo in the outbox should be marked as waiting: see SETTLE_MS. */
export function useShowsAsWaiting(item: OutboxItem | undefined): boolean {
  const unreachable = useReachability() === "unreachable";
  const settled = useSettled(item?.record.createdAt);
  return Boolean(item) && (unreachable || settled);
}

export interface SyncStatus {
  /** What to tell the user, in one word: nothing, offline, memos waiting, or memos that need them. */
  kind: "synced" | "offline" | "waiting" | "failed";
  /** Memos saved on this device that will sync by themselves. */
  waiting: number;
  /** Memos the server did not accept, which need the user. */
  failed: number;
  items: OutboxItem[];
}

/** The one status the app shows: is it offline, and is anything waiting or stuck. */
export function useSyncStatus(): SyncStatus {
  const items = useOutboxItems();
  const unreachable = useReachability() === "unreachable";
  const failed = items.filter((item) => item.record.state === "rejected").length;
  const queued = items.filter((item) => item.record.state !== "rejected");
  const settled = useSettled(queued[0]?.record.createdAt);
  const waiting = queued.length;
  const kind = unreachable ? "offline" : failed > 0 ? "failed" : waiting > 0 && settled ? "waiting" : "synced";
  return { kind, waiting, failed, items };
}

/** What the user can do with an unsent memo. */
export function useOutboxActions() {
  const queryClient = useQueryClient();
  return {
    /** Puts a rejected memo back in the queue and sends. */
    retry: useCallback(async (id: string) => {
      await retryOutboxRecord(id);
      requestOutboxDrain();
    }, []),
    /** Removes an unsent memo for good, with the comments queued on it. */
    discard: useCallback(
      async (id: string) => {
        try {
          await discardOutboxRecord(id);
          requestOutboxDrain();
        } catch (error) {
          // The dialog that asked stays open to try again, and says why it is still there.
          showErrorToast(getErrorMessage(error));
          throw error;
        }
        // Its page may have read it from the outbox into the detail cache.
        queryClient.removeQueries({ queryKey: memoKeys.detail(memoNameOf(id)), exact: true });
      },
      [queryClient],
    ),
    /** Tries to sync everything that is waiting, now. */
    syncNow: useCallback(() => requestOutboxDrain(), []),
  };
}

/**
 * Runs the outbox for the signed-in user: loads it, shows only that user's items, and sends
 * them whenever the server answers. Mounted once, at the root.
 */
export function useOutboxRuntime(user: string | undefined) {
  const queryClient = useQueryClient();
  // One spell without the server: whether there was one, and how many memos synced after it.
  const spell = useRef({ offline: false, synced: 0 });

  // When the server is back and everything that waited has synced, say so once. A connection
  // that dropped and returned with nothing waiting stays silent.
  useEffect(() => {
    if (!user) return;
    const check = () => {
      if (getReachability() === "unreachable") {
        spell.current.offline = true;
        return;
      }
      if (!spell.current.offline) return;
      if (getOutboxItems().some((item) => item.record.state !== "rejected")) return;
      const { synced } = spell.current;
      spell.current = { offline: false, synced: 0 };
      if (synced > 0) toast.add({ title: translate("offline.back-online", { count: synced }), type: "success" });
    };
    check();
    const stops = [subscribeReachability(check), subscribeOutbox(check)];
    return () => stops.forEach((stopListening) => stopListening());
  }, [user]);

  useEffect(() => {
    setOutboxUser(user);
  }, [user]);

  // The user's size limits, so a memo that is too large is refused when it is saved and not
  // hours later from the queue. Failing to learn them only means the server decides.
  useEffect(() => {
    if (user) void queryClient.prefetchQuery({ ...userUsageQueryOptions(user), staleTime: 5 * 60 * 1000 });
  }, [user, queryClient]);

  // A memo another tab sent is in that tab's caches, not in this one's: fetch what changed.
  useEffect(() => {
    if (!user) return;
    return subscribeOutboxElsewhere((removed) => {
      if (removed.length === 0) return;
      void queryClient.invalidateQueries({ queryKey: memoKeys.all });
      void queryClient.invalidateQueries({ queryKey: userKeys.stats() });
    });
  }, [user, queryClient]);

  // The outbox could not be read at the start, when another tab held the database for a
  // moment. Each time the tab is shown again it is read once more, until it can be.
  useEffect(() => {
    if (!user) return;
    const retry = () => {
      if (document.visibilityState !== "visible" || isOutboxAvailable()) return;
      // What it finds is sent: the drain's own look, at this same moment, came too early.
      void loadOutbox().then(() => {
        if (isOutboxAvailable()) requestOutboxDrain();
      });
    };
    document.addEventListener("visibilitychange", retry);
    return () => document.removeEventListener("visibilitychange", retry);
  }, [user]);

  useEffect(() => {
    if (!user) return;
    let stop: (() => void) | undefined;
    let cancelled = false;
    void loadOutbox().then(() => {
      if (cancelled) return;
      stop = startOutboxDrain({
        onSent: (memo, request) => {
          if (spell.current.offline) spell.current.synced++;
          return applyCreatedMemo(queryClient, memo, request.memo?.parent || undefined);
        },
        upload: (spec, file) => uploadWithSpec(spec, file),
      });
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [user, queryClient]);
}
