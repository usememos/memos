import { create } from "@bufbuild/protobuf";
import { FieldMaskSchema } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import {
  type Mutation,
  type MutationKey,
  mutationOptions,
  type QueryClient,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import { memoServiceClient } from "@/connect";
import { attachmentKeys } from "@/hooks/useAttachmentQueries";
import { memoShareKeys } from "@/hooks/useMemoShareQueries";
import { userKeys } from "@/hooks/useUserQueries";
import { buildMemoCommentsFilter, buildMemoNamesFilter } from "@/lib/cel-filter";
import { DEFAULT_LIST_MEMOS_PAGE_SIZE } from "@/lib/constants";
import { ERROR_REASON_MEMO_SHARE_CONFLICT, hasErrorReason } from "@/lib/error";
import { extractMemoTags } from "@/lib/memo-ast";
import { isMemo, mapMemoCollection, memosInQueryData } from "@/lib/memo-collection";
import { canQueueMemo, enqueueMemo, getOutboxUser, getPendingMemo, type QueuedFile, subscribeOutbox } from "@/lib/offline/outbox";
import { requestOutboxDrain } from "@/lib/offline/outbox-drain";
import { getReachability, onReachable } from "@/lib/offline/reachability";
import { forgetUnavailableMemo } from "@/lib/offline/reading-copy";
import { shouldRetry } from "@/lib/query-client";
import { State } from "@/types/proto/api/common_pb";
import type { ListMemosRequest, Memo, Reaction, SemanticSearchMemosRequest } from "@/types/proto/api/memo_service_pb";
import {
  CreateMemoRequestSchema,
  ListMemosRequestSchema,
  MemoSchema,
  SemanticSearchMemosRequestSchema,
} from "@/types/proto/api/memo_service_pb";

// Query keys factory for consistent cache management
export const memoKeys = {
  all: ["memos"] as const,
  lists: () => [...memoKeys.all, "list"] as const,
  list: (filters: Partial<ListMemosRequest>) => [...memoKeys.lists(), filters] as const,
  /** An AI search: memos closest in meaning to a phrase. Kept apart from lists, whose order is by time. */
  semanticSearch: (request: Partial<SemanticSearchMemosRequest>) => [...memoKeys.all, "semanticSearch", request] as const,
  details: () => [...memoKeys.all, "detail"] as const,
  detail: (name: string) => [...memoKeys.details(), name] as const,
  comments: (name: string) => [...memoKeys.all, "comments", name] as const,
  lookups: () => [...memoKeys.all, "lookup"] as const,
  lookup: (name: string) => [...memoKeys.lookups(), name] as const,
  linkMetadata: (url: string) => [...memoKeys.all, "linkMetadata", url] as const,
};

export const memoDetailQueryOptions = (name: string) =>
  queryOptions({
    queryKey: memoKeys.detail(name),
    queryFn: async ({ client, signal }) => {
      // A memo still in the outbox does not exist on the server yet. Asking for it would
      // answer NotFound, and the code below would then strip it from every cached view.
      const pending = getPendingMemo(name);
      if (pending) return pending;
      try {
        return await memoServiceClient.getMemo({ name }, { signal });
      } catch (error) {
        if (!isMemoUnavailableError(error)) throw error;
        // Store a content-free result, replacing any formerly readable detail.
        // Remove copies and snippets so collection fallbacks cannot revive them.
        await forgetUnavailableMemo(client, name);
        return null;
      }
    },
    retry: shouldRetry,
    staleTime: 1000 * 10,
    // A previous denial cannot establish access on a new visit, even while fresh.
    refetchOnMount: (query) => (query.state.data === null ? "always" : true),
  });

export function isMemoUnavailableError(error: unknown): boolean {
  return error instanceof ConnectError && (error.code === Code.PermissionDenied || error.code === Code.NotFound);
}

type MemoPatch = Partial<Memo> & Pick<Memo, "name">;

function patchMemos(memos: Memo[], update: MemoPatch): Memo[] {
  let changed = false;
  const next = memos.map((memo) => {
    if (memo.name !== update.name) return memo;
    changed = true;
    return { ...memo, ...update };
  });
  return changed ? next : memos;
}

function findMemoInQueryData(data: unknown, name: string): Memo | undefined {
  for (const memo of memosInQueryData(data)) {
    if (memo.name === name) return memo;
  }
  return undefined;
}

/** The query roots that hold memos: the memo queries, and shared memos under their tokens. */
const MEMO_QUERY_ROOTS = [memoKeys.all, memoShareKeys.all] as const;

/**
 * Looks a memo up by name in the collections already fetched (lists, comments,
 * the calendar month): a seed for a detail query that would otherwise refetch
 * a memo the page already shows. A detail cached as unavailable (`null`) wins.
 */
export function findMemoInCollectionQueries(queryClient: QueryClient, name: string, freshOnly = false): Memo | undefined {
  if (queryClient.getQueryData(memoKeys.detail(name)) === null) return undefined;
  for (const [key, data] of queryClient.getQueriesData<unknown>({ queryKey: memoKeys.all })) {
    if (isMemo(data)) continue;
    const state = queryClient.getQueryState(key);
    if (freshOnly && (!state || state.isInvalidated || state.dataUpdatedAt < Date.now() - 10_000)) continue;
    const memo = findMemoInQueryData(data, name);
    if (memo) return memo;
  }
  return undefined;
}

/**
 * The freshest copy of a memo any query holds, by name: a detail, a shared memo, or
 * an entry in a list, comment page or month. `null` when a detail query recorded it as
 * unavailable, `undefined` when no query holds it.
 */
export function findMemoRecord(queryClient: QueryClient, name: string): Memo | null | undefined {
  if (queryClient.getQueryData(memoKeys.detail(name)) === null) return null;
  // A memo still in the outbox is in no query: it is read from the outbox itself, at once,
  // with no request. That matters most while the server is unreachable and queries are paused.
  const pending = getPendingMemo(name);
  if (pending) return pending;
  let found: Memo | undefined;
  let foundAt = -1;
  for (const root of MEMO_QUERY_ROOTS) {
    for (const query of queryClient.getQueryCache().findAll({ queryKey: root })) {
      if (query.state.dataUpdatedAt < foundAt || (query.state.dataUpdatedAt === foundAt && !isMemo(query.state.data))) continue;
      const memo = findMemoInQueryData(query.state.data, name);
      if (memo) {
        found = memo;
        foundAt = query.state.dataUpdatedAt;
      }
    }
  }
  return found;
}

function patchMemoInCollectionQueries(queryClient: QueryClient, update: MemoPatch) {
  queryClient.setQueriesData<unknown>({ queryKey: memoKeys.all }, (data: unknown) =>
    isMemo(data) ? data : mapMemoCollection(data, (memos) => patchMemos(memos, update)),
  );
}

/** Updates reactions wherever a memo is cached without replacing its other fields. */
export function updateMemoReactions(queryClient: QueryClient, name: string, update: (reactions: Reaction[]) => Reaction[]) {
  const current = findMemoRecord(queryClient, name);
  if (!current) return;
  const reactions = update(current.reactions);
  const patch = (memo: Memo) => (memo.name === name ? { ...memo, reactions } : memo);
  for (const root of MEMO_QUERY_ROOTS) {
    queryClient.setQueriesData<unknown>({ queryKey: root }, (data: unknown) =>
      isMemo(data) ? patch(data) : mapMemoCollection(data, (memos) => memos.map(patch)),
    );
  }
}

/** Observe changes to memo data without reacting to observer mounts or fetch status alone. */
function subscribeMemoRecords(client: QueryClient, notify: () => void) {
  const unsubscribeCache = client.getQueryCache().subscribe((event) => {
    if (
      event.type !== "removed" &&
      !(event.type === "updated" && (event.action.type === "success" || event.action.type === "setState" || event.action.type === "error"))
    )
      return;
    if (MEMO_QUERY_ROOTS.some((key) => key[0] === event.query.queryKey[0])) notify();
  });
  const unsubscribeOutbox = subscribeOutbox(notify);
  return () => {
    unsubscribeCache();
    unsubscribeOutbox();
  };
}

/**
 * A memo by name, read from whatever query already holds it, with no request of its
 * own: a card in a list reads the list's copy and follows the list's refetches and the
 * mutations' optimistic patches. Returns `null` for a memo recorded as unavailable and
 * `undefined` for one no query holds.
 */
export function useMemoRecord(name: string): Memo | null | undefined {
  const queryClient = useQueryClient();
  const subscribe = useCallback((onChange: () => void) => subscribeMemoRecords(queryClient, onChange), [queryClient]);
  const getSnapshot = useCallback(() => findMemoRecord(queryClient, name), [queryClient, name]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * A memo by name for a surface that shows it: the copy a query already holds, or else
 * one fetch of the detail. Unlike `useMemo`, it never refetches on its own, so a list
 * of cards costs no requests beyond the list's.
 */
export function useMemoByName(name: string, options?: { enabled?: boolean }) {
  const record = useMemoRecord(name);
  const query = useQuery({
    ...memoDetailQueryOptions(name),
    enabled: (options?.enabled ?? true) && record === undefined,
  });
  const data = record ?? undefined;
  return {
    data,
    isUnavailable: record === null,
    isLoading: record === undefined && query.isLoading,
    error: record === undefined ? query.error : null,
  };
}

type MemoLookupWaiter = { resolve: (memo: Memo | null) => void; reject: (error: unknown) => void };

/** One request carries at most this many names; a page of comments rarely names more parents. */
const MEMO_LOOKUP_BATCH_SIZE = 50;
const pendingMemoLookups = new Map<string, MemoLookupWaiter[]>();
let memoLookupScheduled = false;

async function getMemoOrNull(name: string): Promise<Memo | null> {
  try {
    return await memoServiceClient.getMemo({ name });
  } catch (error) {
    if (isMemoUnavailableError(error)) return null;
    throw error;
  }
}

async function flushMemoLookups() {
  memoLookupScheduled = false;
  const lookups = new Map(pendingMemoLookups);
  pendingMemoLookups.clear();
  const names = [...lookups.keys()];
  const settle = (name: string, outcome: (waiter: MemoLookupWaiter) => void) => lookups.get(name)?.forEach(outcome);

  for (let start = 0; start < names.length; start += MEMO_LOOKUP_BATCH_SIZE) {
    const batch = names.slice(start, start + MEMO_LOOKUP_BATCH_SIZE);
    try {
      const { memos } = await memoServiceClient.listMemos(
        create(ListMemosRequestSchema, { filter: buildMemoNamesFilter(batch), pageSize: batch.length }),
      );
      const listed = new Map(memos.map((memo) => [memo.name, memo]));
      await Promise.all(
        batch.map(async (name) => {
          try {
            // The list holds active memos only. One it leaves out may be archived and still
            // readable, or gone; asking for it by name tells which.
            const memo = listed.get(name) ?? (await getMemoOrNull(name));
            settle(name, (waiter) => waiter.resolve(memo));
          } catch (error) {
            settle(name, (waiter) => waiter.reject(error));
          }
        }),
      );
    } catch (error) {
      for (const name of batch) settle(name, (waiter) => waiter.reject(error));
    }
  }
}

/** Resolves a memo by name, or `null` when it is unavailable. Lookups made together share one list request. */
function lookupMemo(name: string): Promise<Memo | null> {
  return new Promise((resolve, reject) => {
    pendingMemoLookups.set(name, [...(pendingMemoLookups.get(name) ?? []), { resolve, reject }]);
    if (memoLookupScheduled) return;
    // A timer, not a microtask: the cards of one render start their lookups in separate effects.
    memoLookupScheduled = true;
    setTimeout(flushMemoLookups, 0);
  });
}

const memoLookupQueryOptions = (name: string) =>
  queryOptions({
    queryKey: memoKeys.lookup(name),
    queryFn: () => lookupMemo(name),
    retry: shouldRetry,
    staleTime: 1000 * 60,
  });

/** One page can show many snippets and photos of the same memos. Share their reads and batch missing names. */
export function createMemoLookupStore(client: QueryClient) {
  const listeners = new Set<() => void>();
  let unsubscribe: (() => void) | undefined;
  function snapshot() {
    const records = new Map<string, Memo | null | undefined | "error">();
    return (name: string) => {
      if (!records.has(name)) {
        let memo: Memo | null | undefined | "error" = findMemoRecord(client, name);
        if (memo === undefined) {
          const state = client.getQueryState(memoKeys.lookup(name));
          if (state?.status === "error") memo = "error";
          else if (state?.data === null) memo = null;
        }
        records.set(name, memo);
      }
      return records.get(name);
    };
  }
  // Prefetches have no observer to retry them. Forget only failed lookups on a new visit or reconnect.
  const retryFailed = () =>
    client.removeQueries({
      queryKey: memoKeys.lookups(),
      type: "inactive",
      predicate: (query) => query.state.status === "error",
    });
  let read = snapshot();
  const refresh = () => {
    read = snapshot();
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => read,
    subscribe(listener: () => void) {
      if (!listeners.size) {
        retryFailed();
        const stop = subscribeMemoRecords(client, refresh);
        const stopRetry = onReachable(retryFailed);
        unsubscribe = () => {
          stop();
          stopRetry();
        };
        // Catch any changes between rendering the first subscriber and subscribing.
        read = snapshot();
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          unsubscribe?.();
          read = snapshot();
        }
      };
    },
    load(name: string) {
      void client.prefetchQuery(memoLookupQueryOptions(name));
    },
  };
}

/**
 * A memo by name for a line that only names it, such as a comment card naming its parent:
 * the copy a query already holds, or else a lookup batched with the others made at the same
 * time. A list of such cards costs one request for all the memos they name, not one each.
 */
export function useMemoLookup(name: string, options?: { enabled?: boolean }) {
  const record = useMemoRecord(name);
  const query = useQuery({
    ...memoLookupQueryOptions(name),
    enabled: (options?.enabled ?? true) && record === undefined,
  });
  return {
    data: record ?? undefined,
    isUnavailable: record === null || (record === undefined && query.data === null),
    isLoading: record === undefined && query.isLoading,
    error: record === undefined ? query.error : null,
  };
}

export function useMemos(request: Partial<ListMemosRequest> = {}) {
  return useQuery({
    queryKey: memoKeys.list(request),
    queryFn: async () => {
      const response = await memoServiceClient.listMemos(create(ListMemosRequestSchema, request as Record<string, unknown>));
      return response;
    },
  });
}

export function useInfiniteMemos(request: Partial<ListMemosRequest> = {}, options?: { enabled?: boolean }) {
  return useInfiniteQuery({
    queryKey: memoKeys.list(request),
    queryFn: async ({ pageParam, signal }) => {
      const response = await memoServiceClient.listMemos(
        create(ListMemosRequestSchema, {
          ...request,
          pageToken: pageParam || "",
        } as Record<string, unknown>),
        { signal },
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

/**
 * Memos closest in meaning to a phrase, closest first, through the instance's AI provider. Each page
 * is a provider call that the server charges to the person's hourly AI search allowance, so a failure
 * is not retried automatically.
 */
export function useInfiniteSemanticSearch(request: Partial<SemanticSearchMemosRequest>, options?: { enabled?: boolean }) {
  return useInfiniteQuery({
    queryKey: memoKeys.semanticSearch(request),
    queryFn: async ({ pageParam, signal }) =>
      memoServiceClient.semanticSearchMemos(
        create(SemanticSearchMemosRequestSchema, { ...request, pageToken: pageParam || "" } as Record<string, unknown>),
        { signal },
      ),
    initialPageParam: "",
    getNextPageParam: (lastPage) => lastPage.nextPageToken || undefined,
    retry: false,
    staleTime: 1000 * 60,
    gcTime: 1000 * 60 * 5,
    enabled: options?.enabled ?? true,
  });
}

export function useMemo(name: string, options?: { enabled?: boolean }) {
  const query = useQuery({
    ...memoDetailQueryOptions(name),
    enabled: options?.enabled ?? true,
  });
  return { ...query, data: query.data ?? undefined, isUnavailable: query.data === null };
}

function isHTTPURL(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function useLinkMetadata(url: string, options?: { enabled?: boolean }) {
  const trimmedUrl = url.trim();

  return useQuery({
    queryKey: memoKeys.linkMetadata(trimmedUrl),
    queryFn: async () => {
      const metadata = await memoServiceClient.getLinkMetadata({ url: trimmedUrl });
      return metadata;
    },
    enabled: (options?.enabled ?? true) && isHTTPURL(trimmedUrl),
    staleTime: 1000 * 60 * 60 * 24,
    gcTime: 1000 * 60 * 60 * 24,
  });
}

function refreshMemoStatsAndAttachments(client: QueryClient) {
  void client.invalidateQueries({ queryKey: userKeys.stats() });
  void client.invalidateQueries({ queryKey: attachmentKeys.lists() });
}

function refreshMemoLists(client: QueryClient, includeRelated = false) {
  refreshMemoStatsAndAttachments(client);
  return client.invalidateQueries({ queryKey: includeRelated ? memoKeys.all : memoKeys.lists() });
}

/**
 * Takes a memo the server has just created into the caches: its detail, and every list,
 * count and attachment list it changes. Resolves once the memo lists on screen have
 * refetched, so a caller can keep showing a placeholder until the real memo is there.
 */
export async function applyCreatedMemo(queryClient: QueryClient, newMemo: Memo, parent?: string): Promise<void> {
  queryClient.setQueryData(memoKeys.detail(newMemo.name), newMemo);
  if (parent) {
    // The parent's comment list and its comment count.
    void queryClient.invalidateQueries({ queryKey: memoKeys.comments(parent) });
    void queryClient.invalidateQueries({ queryKey: memoKeys.detail(parent) });
  }
  await refreshMemoLists(queryClient);
}

/**
 * Creates a memo, or a comment on `parent`: a memo created with that parent.
 *
 * A new memo or comment goes to the outbox first and is sent from there, so it is never
 * lost to a dead connection or a reload. The mutation then resolves at once with the memo
 * as it will look, under the name it will have; the outbox takes it into the caches once
 * the server confirms it. Only while the browser cannot keep an outbox does a create go
 * straight to the server.
 */
export function useCreateMemo() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ memo, parent, files }: { memo: Memo; parent?: string; files?: QueuedFile[] }) => {
      const user = getOutboxUser();
      if (user && canQueueMemo()) {
        const request = create(CreateMemoRequestSchema, { memo: parent ? { ...memo, parent } : memo });
        const pending = await enqueueMemo(request, user, files);
        requestOutboxDrain();
        return pending;
      }
      // Files are only handed over for the outbox. Without it they were never uploaded, and
      // creating the memo now would silently drop them.
      if (files && files.length > 0) throw new Error("This browser cannot keep unsent files");
      return await memoServiceClient.createMemo({ memo: parent ? { ...memo, parent } : memo });
    },
    onSuccess: (newMemo, { parent }) => {
      // Still in the outbox: nothing changed on the server yet.
      if (getPendingMemo(newMemo.name)) return;
      void applyCreatedMemo(queryClient, newMemo, parent);
    },
  });
}

/**
 * Resolves when the update made with `variables` is the oldest of its memo's updates still pending. A memo's updates
 * are sent one at a time, in the order they were made: sent together, two quick updates of one memo (pin then unpin)
 * can finish in either order, and the older reply would overwrite the newer change in the cache. React Query's
 * `scope` orders mutations the same way, but holds a queued one while the page is hidden, so an update made just
 * before leaving the tab would stay unsent until the return.
 */
function memoUpdateTurn(queryClient: QueryClient, mutationKey: MutationKey, variables: unknown): Promise<void> {
  const cache = queryClient.getMutationCache();
  // An update no longer in the cache (the client was cleared) has nothing left to wait for.
  const isTurn = () =>
    cache.findAll({ mutationKey, exact: true, status: "pending" }).findIndex((mutation) => mutation.state.variables === variables) <= 0;
  if (isTurn()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = cache.subscribe(() => {
      if (!isTurn()) return;
      unsubscribe();
      resolve();
    });
  });
}

// A refetch can overwrite a newer optimistic patch. Defer it without holding up the mutation queue.
function refreshAfterMemoUpdates(client: QueryClient, mutationKey: MutationKey, refresh: () => Promise<void> | undefined) {
  if (!client.isMutating({ mutationKey })) return refresh();
  const unsubscribe = client.getMutationCache().subscribe(() => {
    if (client.isMutating({ mutationKey })) return;
    unsubscribe();
    void refresh();
  });
}

/** What a memo update keeps while it is pending: the memo to roll back to, and its optimistic patch. */
type MemoUpdateContext = { previousMemo?: Memo; memoPatch?: MemoPatch };

/** Updates memo `name`; its updates share one queue. Only a caller with no memo to update yet passes `undefined`. */
export function useUpdateMemo(name: string | undefined) {
  return useMutation(updateMemoOptions(useQueryClient(), name));
}

function updateMemoOptions(queryClient: QueryClient, name: string | undefined, batch = false) {
  // A key per memo, which is what its queue is found by. A hook that moves to another memo detaches from its running
  // update, which would otherwise take on the new key and leave its memo's queue.
  const mutationKey = ["memo-update", name];
  // This memo's updates queued behind the one settling now, oldest first. That one still counts as pending and is the oldest.
  const queuedUpdates = () => queryClient.getMutationCache().findAll({ mutationKey, exact: true, status: "pending" }).slice(1);
  // Puts the queued updates on `base`, the memo as the update settling now leaves it: each takes the memo under it as
  // its rollback snapshot and adds its optimistic patch. A snapshot taken earlier holds the patches of the updates ahead
  // of it, saved or not, and none of their replies. Returns the memo with every queued patch on it.
  const rebaseQueued = (base: Memo, queued: Mutation[]) =>
    queued.reduce((memo, { state }) => {
      const context = state.context as MemoUpdateContext | undefined;
      if (!context?.memoPatch) return memo;
      context.previousMemo = memo;
      return { ...memo, ...context.memoPatch };
    }, base);
  // Refetches what an update changes outside the memo itself: the lists it belongs to, and its parent's comments.
  const invalidateAround = (memo: Memo) => {
    if (!batch) queryClient.invalidateQueries({ queryKey: memoKeys.lists() });
    if (memo.parent) {
      // The parent's comment list, and the parent itself, which carries the comment count.
      queryClient.invalidateQueries({ queryKey: memoKeys.comments(memo.parent) });
      queryClient.invalidateQueries({ queryKey: memoKeys.detail(memo.parent) });
    }
  };

  return mutationOptions({
    mutationKey,
    mutationFn: async (variables: { update: Partial<Memo>; updateMask: string[]; editContent?: (content: string) => string }) => {
      await memoUpdateTurn(queryClient, mutationKey, variables);
      let update = variables.update;
      if (variables.editContent) {
        // The page may show an older text than the server has. The edit goes onto the server's.
        const current = await memoServiceClient.getMemo({ name: update.name });
        const content = variables.editContent(current.content);
        if (content === current.content) return current;
        update = { ...update, content };
      }
      const memo = await memoServiceClient.updateMemo({
        memo: create(MemoSchema, update as Record<string, unknown>),
        updateMask: create(FieldMaskSchema, { paths: variables.updateMask }),
      });
      return memo;
    },
    onMutate: async ({ update, updateMask }): Promise<MemoUpdateContext> => {
      if (updateMask.includes("space")) return {};
      if (!update.name) {
        return {};
      }

      // Cancel outgoing refetches to prevent race conditions
      await queryClient.cancelQueries({ queryKey: memoKeys.all });

      // Snapshot previous value for rollback on error
      const previousMemo =
        queryClient.getQueryData<Memo>(memoKeys.detail(update.name)) || findMemoInCollectionQueries(queryClient, update.name);
      const memoPatch: MemoPatch = { ...update, name: update.name };
      if (updateMask.includes("content")) memoPatch.tags = extractMemoTags(update.content ?? "");

      // Optimistically update the cache
      if (previousMemo) {
        queryClient.setQueryData(memoKeys.detail(update.name), { ...previousMemo, ...memoPatch });
      }
      patchMemoInCollectionQueries(queryClient, memoPatch);

      return { previousMemo, memoPatch };
    },
    onError: (_err, { updateMask }, context) => {
      const queued = queuedUpdates();
      const previousMemo = context?.previousMemo;
      // Roll back to the memo before this update, with the patches of the updates queued behind it kept on top
      if (previousMemo) {
        const restored = rebaseQueued(previousMemo, queued);
        queryClient.setQueryData(memoKeys.detail(previousMemo.name), restored);
        patchMemoInCollectionQueries(queryClient, restored);
      }
      // A newer update queued behind this one refetches instead: a refetch sent now could answer after its reply.
      if (queued.length > 0) return;
      if (!previousMemo) {
        if (batch && updateMask.includes("space")) return;
        queryClient.invalidateQueries({ queryKey: memoKeys.all });
        return;
      }
      // The server's copy, in case it is what refused the update, and the refetches an update saved ahead of this one
      // left to it.
      queryClient.invalidateQueries({ queryKey: memoKeys.detail(previousMemo.name) });
      invalidateAround(previousMemo);
    },
    onSuccess: (updatedMemo, { updateMask }) => {
      const queued = queuedUpdates();
      if (!batch) refreshMemoStatsAndAttachments(queryClient);
      // An archive or private transition can end a Space admin's read access.
      if (!updatedMemo.creator && (updateMask.includes("state") || updateMask.includes("visibility"))) {
        // A refused update queued behind this one must not restore the old content.
        for (const mutation of queued) {
          const context = mutation.state.context as MemoUpdateContext | undefined;
          if (context) context.previousMemo = undefined;
        }
        queryClient.setQueryData(memoKeys.detail(updatedMemo.name), null);
        return forgetUnavailableMemo(queryClient, updatedMemo.name);
      }
      if (!batch && updateMask.includes("space")) {
        const refresh = () => queryClient.invalidateQueries({ queryKey: memoKeys.all });
        if (queued.length) refreshAfterMemoUpdates(queryClient, mutationKey, refresh);
        else void refresh();
      }
      // Update cache with server response, under the patches of the updates queued behind this one
      const memo = rebaseQueued(updatedMemo, queued);
      queryClient.setQueryData(memoKeys.detail(updatedMemo.name), memo);
      patchMemoInCollectionQueries(queryClient, memo);
      // A newer update queued behind this one refetches instead: a refetch sent now could answer after its reply.
      if (queued.length > 0) return;
      invalidateAround(updatedMemo);
    },
  });
}

export function useDeleteMemo() {
  return useMutation(deleteMemoOptions(useQueryClient()));
}

function deleteMemoOptions(queryClient: QueryClient, batch = false) {
  return mutationOptions({
    mutationFn: async (name: string) => {
      await memoServiceClient.deleteMemo({ name });
      return name;
    },
    onSuccess: async (name) => {
      await queryClient.cancelQueries({
        queryKey: memoKeys.all,
        predicate: (query) => query.queryKey[2] === name || Boolean(findMemoInQueryData(query.state.data, name)),
      });
      queryClient.setQueryData(memoKeys.detail(name), null);
      await forgetUnavailableMemo(queryClient, name);
      if (!batch) refreshMemoLists(queryClient);
    },
  });
}

export type MemoAudienceUpdate = Pick<Memo, "name"> & Partial<Pick<Memo, "space" | "visibility">>;
export type MemoBatchAction =
  | { type: "archive" | "restore" | "delete"; names: string[] }
  | { type: "update"; updates: MemoAudienceUpdate[] }
  // `edit` gets the content the server holds now, and returns null when it cannot change it.
  | { type: "content"; names: string[]; edit: (name: string, content: string) => string | null };

/** Edits a memo's latest content, not the copy the list loaded, which another device may have changed since. */
async function editMemoContent(client: QueryClient, name: string, edit: (name: string, content: string) => string | null) {
  // An update still on its way would be overwritten.
  if (client.isMutating({ mutationKey: ["memo-update", name] })) throw new Error("memo is being updated");
  const { content: before, attachments } = await memoServiceClient.getMemo({ name });
  const content = edit(name, before);
  if (content === null) throw new Error("memo content cannot be edited");
  if (content === before) return;
  // The composer does not save a memo with nothing in it either.
  if (!content.trim() && attachments.length === 0) throw new Error("memo would be empty");
  const mutation = client.getMutationCache().build(client, updateMemoOptions(client, name, true));
  await mutation.execute({ update: { name, content }, updateMask: ["content"] });
}

/** Keep each memo's update queue and deletion cleanup, but refresh the feed only once. */
export async function applyMemoBatch(client: QueryClient, owner: string, action: MemoBatchAction) {
  const names = action.type === "update" ? action.updates.map(({ name }) => name) : action.names;
  const cache = client.getMutationCache();
  const succeeded: string[] = [];
  const failed: string[] = [];
  let shareConflict = false;
  for (const [index, name] of names.entries()) {
    if (getOutboxUser() !== owner || getReachability() === "unreachable") {
      failed.push(...names.slice(index));
      break;
    }
    try {
      if (action.type === "delete") {
        await cache.build(client, deleteMemoOptions(client, true)).execute(name);
      } else if (action.type === "content") {
        await editMemoContent(client, name, action.edit);
      } else {
        const update =
          action.type === "update" ? action.updates[index] : { name, state: action.type === "archive" ? State.ARCHIVED : State.NORMAL };
        const updateMask = Object.keys(update).filter((path) => path !== "name");
        await cache.build(client, updateMemoOptions(client, name, true)).execute({ update, updateMask });
      }
      succeeded.push(name);
    } catch (error) {
      shareConflict ||= hasErrorReason(error, ERROR_REASON_MEMO_SHARE_CONFLICT);
      failed.push(name);
    }
  }
  // Space writes defer even their error refresh. Recheck references and lookups once for the whole batch.
  const touchesSpace = action.type === "update" && action.updates.some((update) => update.space !== undefined);
  if (succeeded.length || touchesSpace) {
    await refreshAfterMemoUpdates(client, ["memo-update"], () => {
      if (getOutboxUser() === owner) return refreshMemoLists(client, touchesSpace);
    });
  }
  return { succeeded, failed, shareConflict };
}

/** The comments directly on memo `name`, newest first: the memos whose parent it is. */
export function useMemoComments(name: string, options?: { enabled?: boolean; pageSize?: number }) {
  return useQuery({
    queryKey: [...memoKeys.comments(name), options?.pageSize ?? 0],
    queryFn: async () => {
      const response = await memoServiceClient.listMemos(
        create(ListMemosRequestSchema, {
          filter: buildMemoCommentsFilter(name),
          pageSize: options?.pageSize ?? 0,
        }),
      );
      return response;
    },
    enabled: options?.enabled ?? true,
    staleTime: 1000 * 60, // 1 minute
  });
}

// useInfiniteMemoComments paginates through every comment via nextPageToken, instead of
// stopping at the server's default page size (the cause of comments being truncated to 10).
export function useInfiniteMemoComments(name: string, options?: { enabled?: boolean; pageSize?: number }) {
  const pageSize = options?.pageSize ?? DEFAULT_LIST_MEMOS_PAGE_SIZE;
  return useInfiniteQuery({
    queryKey: [...memoKeys.comments(name), "infinite", pageSize],
    queryFn: async ({ pageParam }) => {
      const response = await memoServiceClient.listMemos(
        create(ListMemosRequestSchema, {
          filter: buildMemoCommentsFilter(name),
          pageSize,
          pageToken: pageParam || "",
        }),
      );
      return response;
    },
    initialPageParam: "",
    getNextPageParam: (lastPage) => lastPage.nextPageToken || undefined,
    select: (data) => data.pages.flatMap((page) => page.memos),
    enabled: options?.enabled ?? true,
    staleTime: 1000 * 60, // 1 minute
  });
}
