import type { InfiniteData } from "@tanstack/react-query";
import type { ListMemosResponse, Memo } from "@/types/proto/api/memo_service_pb";

// The shapes a memo query holds: a memo list response (`memos`, which is also what
// a memo's comments are listed as), a bare array (the calendar month), the
// infinite-query pages of a list response, or one memo (a detail or a shared memo).

export function isMemo(data: unknown): data is Memo {
  return typeof data === "object" && data !== null && typeof (data as { name?: unknown }).name === "string" && "content" in data;
}

function isMemoListResponse(data: unknown): data is ListMemosResponse {
  return typeof data === "object" && data !== null && Array.isArray((data as { memos?: unknown }).memos);
}

export function isInfiniteData(data: unknown): data is InfiniteData<unknown> {
  return typeof data === "object" && data !== null && Array.isArray((data as { pages?: unknown }).pages);
}

export function memosOfPage(page: unknown): Memo[] | undefined {
  if (Array.isArray(page)) return page as Memo[];
  if (isMemoListResponse(page)) return page.memos;
  return undefined;
}

export function* memosInQueryData(data: unknown): Generator<Memo> {
  if (isMemo(data)) {
    yield data;
    return;
  }
  const pages = isInfiniteData(data) ? data.pages : [data];
  for (const page of pages) {
    const memos = memosOfPage(page);
    if (memos) yield* memos;
  }
}

/** Replaces a page's memos, keeping the page's reference when the memos did not change. */
function withMemos<T>(page: T, memos: Memo[]): T {
  if (memosOfPage(page) === memos) return page;
  if (Array.isArray(page)) return memos as T;
  return { ...(page as object), memos } as T;
}

/** Maps every page of memos in a collection query, keeping references where nothing changed. */
export function mapMemoCollection<T>(data: T, map: (memos: Memo[]) => Memo[]): T {
  if (isInfiniteData(data)) {
    const pages = data.pages.map((page) => mapMemoCollection(page, map));
    return pages.some((page, index) => page !== data.pages[index]) ? ({ ...data, pages } as T) : data;
  }
  const memos = memosOfPage(data);
  return memos ? withMemos(data, map(memos)) : data;
}

/** Removes the memo itself and any relation snippets that still quote it. */
export function withoutMemo(data: unknown, name: string): unknown {
  const stripRelations = (memo: Memo): Memo => {
    if (!memo.relations?.length) return memo;
    const relations = memo.relations.filter((relation) => relation.memo?.name !== name && relation.relatedMemo?.name !== name);
    return relations.length === memo.relations.length ? memo : { ...memo, relations };
  };
  if (isMemo(data)) return data.name === name ? null : stripRelations(data);
  return mapMemoCollection(data, (memos) => {
    const next = memos.filter((memo) => memo.name !== name).map(stripRelations);
    return next.length === memos.length && next.every((memo, index) => memo === memos[index]) ? memos : next;
  });
}
