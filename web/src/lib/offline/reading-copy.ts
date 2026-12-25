import type { Query, QueryClient, QueryKey } from "@tanstack/react-query";
import { getDevicePreferences } from "@/lib/device-preferences";
import { memosInQueryData, withoutMemo } from "@/lib/memo-collection";
import { memoNamePrefix } from "@/lib/resource-names";
import type { UserSetting_TagsSetting } from "@/types/proto/api/user_service_pb";
import { SNAPSHOT_STORE, VIEWS_STORE, withStore, withTransaction } from "./db";
import { getPendingMemo } from "./outbox";

/**
 * The reading copy: what the app last showed, kept in the browser so it can be shown again
 * when the server does not answer. It has three parts: a snapshot of the account and the
 * instance the app last started with, the data of the views that were opened, and the
 * attachment images that were displayed (kept by the service worker).
 *
 * It is a copy, never a source: the server is asked first whenever it answers, and the
 * whole copy can be deleted at any time and downloaded again.
 */

/** A copy older than this is not shown: it may come from a session that was revoked since. */
export const READING_COPY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** The most views kept. Beyond it the ones refreshed longest ago are dropped. */
const READING_COPY_MAX_VIEWS = 200;
/** The cache of attachment images, filled by the service worker while it exists. */
const IMAGE_CACHE = "memos-images";
/** Bumped when the shape of what is stored changes. */
const SCHEMA = 1;
const WRITE_DELAY_MS = 250;

interface StoredView {
  hash: string;
  key: QueryKey;
  data: unknown;
  updatedAt: number;
  user: string;
  schema: number;
}

export type SnapshotKind = "account" | "instance";

interface StoredSnapshot {
  kind: SnapshotKind;
  /** The user it was taken for. Empty for the instance snapshot, which is kept only while a user is known. */
  user: string;
  savedAt: number;
  schema: number;
  value: unknown;
}

/**
 * Whether a query's data belongs in the reading copy. This names what is kept, so that a
 * query added later is left out until someone decides it belongs. Kept is what a signed-in
 * user reads: memos, attachments, people's public profiles and counts, the user's own
 * Spaces and their members. Left out is what only an administrator or a Space manager sees
 * (the member list of the instance, counts across every user, invitations), and what is not
 * content (settings, notifications).
 */
export function isStoredQuery(key: QueryKey): boolean {
  const [root, kind, ...rest] = key;
  switch (root) {
    case "memos":
    case "attachments":
      return true;
    case "users":
      if (kind === "stats") return rest[0] !== "all";
      return kind === "detail" || kind === "current" || kind === "memoViews" || kind === "byNames" || kind === "byUsernames";
    case "spaces":
      // ["spaces", "space", viewer, space] and its "members"; never its "invitations".
      return kind === "list" || (kind === "space" && rest[2] !== "invitations");
    default:
      return false;
  }
}

/** Whether this browser can keep a reading copy at all: a secure context with a database. */
export const canKeepReadingCopy = (): boolean =>
  typeof window !== "undefined" && window.isSecureContext === true && typeof indexedDB !== "undefined";

/** Whether the reading copy is on: possible here, and not turned off on this device. */
export const isReadingCopyEnabled = (): boolean => canKeepReadingCopy() && getDevicePreferences().keepOnDevice;

// Counts each clearing of the copy. A read or a write that began before a clearing must not
// bring back what the clearing removed, however quickly the copy is turned on again.
let clearings = 0;
/** Whether the copy is on and has not been cleared since `since`. */
const isStill = (since: number) => clearings === since && isReadingCopyEnabled();

/**
 * Another tab cleared the copy. This tab's count moves with it, so a read or a write that
 * is under way here does not bring back what that tab removed. Exported for tests.
 */
export function noteClearingElsewhere() {
  clearings++;
  for (const { timer } of pendingWrites.values()) clearTimeout(timer);
  pendingWrites.clear();
}

// Set while a clearing has started and not yet finished in full. It outlives the page, so a
// clearing cut short by leaving the page, or one whose deletion failed, is finished by the
// next page before that page reads anything from the copy.
const CLEARING_KEY = "memos-reading-copy-clearing";

function markClearing(pending: boolean) {
  try {
    if (pending) localStorage.setItem(CLEARING_KEY, "1");
    else localStorage.removeItem(CLEARING_KEY);
  } catch {
    // No storage for the mark: the clearing itself is still tried.
  }
}

function isClearingUnfinished(): boolean {
  try {
    return localStorage.getItem(CLEARING_KEY) !== null;
  } catch {
    return false;
  }
}

// Clearings that have started on this page and not yet ended, and whether one of them failed.
const clearingsUnderWay = new Set<Promise<unknown>>();
let clearingFailed = false;
let recovery: Promise<void> | undefined;

/**
 * Whether the copy may be read and written now: no clearing is left unfinished. A clearing
 * still under way is waited for, and one that an earlier page did not finish, or that
 * failed, is tried again first. While it cannot be finished the copy stays closed: nothing
 * is read from it and nothing is added to it, and the next call tries once more.
 */
async function copyIsUsable(): Promise<boolean> {
  if (!isClearingUnfinished()) return true;
  if (clearingsUnderWay.size > 0) await Promise.allSettled([...clearingsUnderWay]);
  if (!isClearingUnfinished()) return true;
  recovery ??= runClearing(true).finally(() => {
    recovery = undefined;
  });
  await recovery;
  return !isClearingUnfinished();
}

const CLEARING_CHANNEL = "memos-reading-copy";
let clearingChannel: BroadcastChannel | null | undefined;

/** Tells the other tabs of a clearing, and hears of theirs. */
function getClearingChannel(): BroadcastChannel | null {
  if (clearingChannel !== undefined) return clearingChannel;
  try {
    clearingChannel = new BroadcastChannel(CLEARING_CHANNEL);
    clearingChannel.onmessage = (event) => {
      if (event.data === "cleared") noteClearingElsewhere();
    };
  } catch {
    clearingChannel = null;
  }
  return clearingChannel;
}

const changeListeners = new Set<() => void>();

/** Calls `listener` whenever this page writes to the copy or clears it. Returns the way to stop. */
export function subscribeReadingCopy(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

function noteCopyChanged() {
  for (const listener of changeListeners) listener();
}

// Views written since the last trim, so a long-lived tab keeps to the cap too.
let writesSinceTrim = 0;
const TRIM_AFTER_WRITES = 25;

const isCurrent = (record: { schema: number }) => record.schema === SCHEMA;
const isFresh = (time: number) => Date.now() - time <= READING_COPY_MAX_AGE_MS;

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

/**
 * Keeps what the app started with, for a later start with no server. A snapshot for a
 * different user than the one stored means someone else signed in: everything kept for the
 * previous user is deleted first.
 */
export async function saveSnapshot(kind: SnapshotKind, user: string, value: unknown): Promise<void> {
  if (kind === "instance") lastInstance = { value };
  if (!isReadingCopyEnabled()) return;
  if (kind === "instance" && viewUser === undefined) {
    // The instance is known before the user is. Nothing is written for a visitor who is
    // not signed in, so it waits in memory until a user is known.
    heldInstance = { value };
    return;
  }
  // Taken before anything is awaited: a sign-out that clears the copy while this write is
  // waiting, or while the stored account is being read, must stop it.
  let since = clearings;
  if (!(await copyIsUsable())) return;
  try {
    if (kind === "account") {
      const previous = await withStore<StoredSnapshot | undefined>(SNAPSHOT_STORE, "readonly", (store) => store.get("account"));
      if (!isStill(since)) return;
      if (previous && previous.user !== user) {
        // Another account's copy goes first. That clearing is this write's own.
        await clearReadingCopy();
        since = clearings;
        // The instance is not the other account's, but went with it. It is kept again.
        if (lastInstance) void saveSnapshot("instance", "", lastInstance.value);
      }
    }
    const snapshot: StoredSnapshot = { kind, user, savedAt: Date.now(), schema: SCHEMA, value };
    await withTransaction(SNAPSHOT_STORE, "readwrite", (transaction) => {
      // Decided as the transaction is made: a clearing that began earlier has already been
      // seen here, and one that begins later runs after this write and removes it.
      if (isStill(since)) transaction.objectStore(SNAPSHOT_STORE).put(snapshot);
    });
    noteCopyChanged();
  } catch (error) {
    console.warn("Could not keep the reading copy snapshot:", error);
  }
}

/** Only sign-in can change the owner. Check and patch the existing copy in one transaction. */
export async function updateSnapshotTags(user: string, userTagsSetting: UserSetting_TagsSetting | undefined): Promise<boolean> {
  if (!isReadingCopyEnabled()) return true;
  const since = clearings;
  const update = (discard: boolean) =>
    withTransaction(SNAPSHOT_STORE, "readwrite", (transaction) => {
      const store = transaction.objectStore(SNAPSHOT_STORE);
      const request = store.get("account");
      request.onsuccess = () => {
        const snapshot: StoredSnapshot | undefined = request.result;
        if (!isStill(since) || !snapshot || snapshot.user !== user || !isCurrent(snapshot)) return;
        if (discard) store.delete("account");
        else store.put({ ...snapshot, value: { ...(snapshot.value as object), userTagsSetting } });
      };
    });

  try {
    if (!(await copyIsUsable())) return false;
    await update(false);
    noteCopyChanged();
    return true;
  } catch (error) {
    // If the new rules won't fit, don't start offline with stale rules. Leave views and drafts intact.
    console.warn("Could not update offline tag settings:", error);
    await update(true).catch((cause) => console.warn("Could not discard stale account snapshot:", cause));
    return false;
  }
}

/** The snapshot to start from, or undefined when there is none worth showing. */
export async function loadSnapshot<T>(kind: SnapshotKind): Promise<{ user: string; value: T } | undefined> {
  if (!isReadingCopyEnabled()) return undefined;
  // Taken first: any clearing from here on, this page's or another tab's, voids the read.
  const since = clearings;
  if (!(await copyIsUsable())) return undefined;
  try {
    const snapshot = await withStore<StoredSnapshot | undefined>(SNAPSHOT_STORE, "readonly", (store) => store.get(kind));
    // The copy may have been turned off or cleared while it was being read.
    if (!isStill(since)) return undefined;
    if (!snapshot || !isCurrent(snapshot) || !isFresh(snapshot.savedAt)) return undefined;
    return { user: snapshot.user, value: snapshot.value as T };
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

let viewUser: string | undefined;
/** The instance snapshot of this start, held until a user is known. */
let heldInstance: { value: unknown } | undefined;
/** The instance as last given to `saveSnapshot`, to keep it again after another account's copy was cleared. */
let lastInstance: { value: unknown } | undefined;
let restoring = 0;
/** Views written a moment ago. `dirty` says the view changed again since and is written once more. */
const pendingWrites = new Map<string, { timer: ReturnType<typeof setTimeout>; query: Query; dirty: boolean }>();

/** Whose views are kept and restored. Set as soon as the identity is known, before any view mounts. */
export function setReadingCopyUser(user: string | undefined) {
  viewUser = user;
  if (user !== undefined && heldInstance) {
    const { value } = heldInstance;
    heldInstance = undefined;
    void saveSnapshot("instance", "", value);
  }
}

const isPendingMemoData = (data: unknown) => {
  const name = (data as { name?: unknown } | null)?.name;
  return typeof name === "string" && name.startsWith(memoNamePrefix) && getPendingMemo(name) !== undefined;
};

async function writeView(query: Query) {
  const user = viewUser;
  const { data, dataUpdatedAt } = query.state;
  if (!user || data === undefined || !isReadingCopyEnabled()) return;
  // A memo still in the outbox is not something the server has shown; it is kept there.
  if (isPendingMemoData(data)) return;
  const record: StoredView = {
    hash: query.queryHash,
    key: query.queryKey,
    data,
    updatedAt: dataUpdatedAt || Date.now(),
    user,
    schema: SCHEMA,
  };
  // Taken before the wait: a clearing that happens meanwhile voids this write.
  const since = clearings;
  if (!(await copyIsUsable())) return;
  try {
    await withTransaction(VIEWS_STORE, "readwrite", (transaction) => {
      if (isStill(since)) transaction.objectStore(VIEWS_STORE).put(record);
    });
  } catch {
    // Data that cannot be stored, or a full disk: the view is simply not kept.
    return;
  }
  noteCopyChanged();
  if (++writesSinceTrim >= TRIM_AFTER_WRITES) void trimViews();
}

/**
 * Writes a view as soon as it has data, then at most once per delay while it keeps
 * changing. The first write is not held back: a view that has just loaded is the one a
 * reload a moment later needs.
 */
function scheduleWrite(query: Query) {
  const pending = pendingWrites.get(query.queryHash);
  if (pending) {
    pending.dirty = true;
    return;
  }
  void writeView(query);
  const entry = {
    query,
    dirty: false,
    timer: setTimeout(() => {
      pendingWrites.delete(query.queryHash);
      if (entry.dirty) scheduleWrite(query);
    }, WRITE_DELAY_MS),
  };
  pendingWrites.set(query.queryHash, entry);
}

/**
 * Writes at once what changed since its last write. Called when the page is hidden or
 * closed, so nothing waits on a timer that will never fire.
 */
function flushWrites() {
  for (const { timer, query, dirty } of pendingWrites.values()) {
    clearTimeout(timer);
    if (dirty) void writeView(query);
  }
  pendingWrites.clear();
}

/**
 * Gives a view that has just been asked for the data it had last time, if it has none yet.
 * Online this shows the last version at once while the fresh one loads; with no server it
 * is all there is. The data keeps the time it was fetched, so it is refreshed as soon as it can be.
 */
async function restoreView(queryClient: QueryClient, query: Query) {
  const user = viewUser;
  if (!user || query.state.data !== undefined || !isReadingCopyEnabled()) return;
  // Taken first: any clearing from here on, this page's or another tab's, voids the read.
  const since = clearings;
  if (!(await copyIsUsable())) return;
  try {
    const record = await withStore<StoredView | undefined>(VIEWS_STORE, "readonly", (store) => store.get(query.queryHash));
    // The copy may have been turned off or cleared while it was being read.
    if (!isStill(since)) return;
    if (!record || record.user !== user || user !== viewUser || !isCurrent(record) || !isFresh(record.updatedAt)) return;
    // The server may have answered while the copy was being read.
    if (query.state.data !== undefined || queryClient.getQueryCache().get(query.queryHash) !== query) return;
    restoring++;
    try {
      queryClient.setQueryData(query.queryKey, record.data, { updatedAt: record.updatedAt });
    } finally {
      restoring--;
    }
  } catch {
    // No copy of this view.
  }
}

function forgetMemoInMemory(client: QueryClient, name: string) {
  for (const [key, data] of client.getQueriesData({ queryKey: ["memos"] })) {
    const next = withoutMemo(data, name);
    if (next !== data) client.setQueryData(key, next);
  }
}

/** A confirmed deletion or refusal must also remove copies in views that are no longer mounted. */
export async function forgetUnavailableMemo(client: QueryClient, name: string) {
  forgetMemoInMemory(client, name);
  const user = viewUser;
  if (!user || !canKeepReadingCopy()) return;
  getClearingChannel()?.postMessage({ user, unavailableMemo: name });
  try {
    await withTransaction(VIEWS_STORE, "readwrite", (transaction) => {
      const request = transaction.objectStore(VIEWS_STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const view = cursor.value as StoredView;
        if (view.user === user && view.key[0] === "memos") {
          const data = withoutMemo(view.data, name);
          if (data !== view.data) cursor.update({ ...view, data });
        }
        cursor.continue();
      };
    });
  } catch {
    // An unreadable view store can still hold the old text. Clear it before the next restore.
    await clearReadingCopy();
  }
}

/** Drops views that are out of date, belong to another user or an incompatible schema, and the oldest beyond the cap. */
export async function trimViews(): Promise<void> {
  writesSinceTrim = 0;
  try {
    const all = (await withStore<StoredView[]>(VIEWS_STORE, "readonly", (store) => store.getAll())) ?? [];
    const keep = all
      .filter((record) => isCurrent(record) && isFresh(record.updatedAt) && (!viewUser || record.user === viewUser))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, READING_COPY_MAX_VIEWS);
    const kept = new Set(keep.map((record) => record.hash));
    for (const record of all) {
      if (kept.has(record.hash)) continue;
      await withTransaction(VIEWS_STORE, "readwrite", (transaction) => {
        const store = transaction.objectStore(VIEWS_STORE);
        const read = store.get(record.hash);
        read.onsuccess = () => {
          // A view fetched again since the scan is a new record under the same key, and stays.
          if ((read.result as StoredView | undefined)?.updatedAt === record.updatedAt) store.delete(record.hash);
        };
      });
    }
  } catch {
    // Trimming is best effort.
  }
}

/**
 * Keeps the reading copy's views in step with the query cache: every view that gets data
 * is written, and every view that is created is given its last data. Started once, with
 * the app's query client.
 *
 * A view that leaves the cache is not deleted from the copy. The cache drops a view a few
 * minutes after its screen is left, and that is exactly a view worth keeping; what is kept
 * is bounded by age and count instead (see `trimViews`).
 */
export function startViewStore(queryClient: QueryClient): () => void {
  // Listening from the start, so a sign-out in another tab is heard here.
  const channel = getClearingChannel();
  const onMessage = (event: MessageEvent) => {
    if (event.data?.user === viewUser && typeof event.data?.unavailableMemo === "string") {
      forgetMemoInMemory(queryClient, event.data.unavailableMemo);
    }
  };
  channel?.addEventListener("message", onMessage);
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    const { query } = event;
    if (!isStoredQuery(query.queryKey)) return;
    if (event.type === "added") {
      void restoreView(queryClient, query);
    } else if (event.type === "removed") {
      const entry = pendingWrites.get(query.queryHash);
      if (entry?.query === query) {
        clearTimeout(entry.timer);
        pendingWrites.delete(query.queryHash);
        if (entry.dirty) void writeView(query);
      }
    } else if (event.type === "updated" && event.action.type === "success") {
      // Data just read back from the copy does not need writing again.
      if (restoring === 0) scheduleWrite(query);
    }
  });
  const handleVisibility = () => {
    if (document.visibilityState === "hidden") flushWrites();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", flushWrites);
    document.addEventListener("visibilitychange", handleVisibility);
  }
  return () => {
    unsubscribe();
    channel?.removeEventListener("message", onMessage);
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", flushWrites);
      document.removeEventListener("visibilitychange", handleVisibility);
    }
  };
}

// ---------------------------------------------------------------------------
// Images and clearing
// ---------------------------------------------------------------------------

async function measureImages() {
  // Only the worker with Web Locks support can populate this cache. Inspecting an
  // empty cache must not create it: its existence enables offline image storage.
  const cache =
    typeof caches !== "undefined" && navigator.locks
      ? await navigator.locks.request(IMAGE_CACHE, { mode: "shared" }, async () =>
          (await caches.has(IMAGE_CACHE)) ? caches.open(IMAGE_CACHE) : undefined,
        )
      : undefined;
  let imageCount = 0;
  let imageBytes = 0;
  if (cache) {
    for (const key of await cache.keys()) {
      const response = await cache.match(key);
      if (!response) continue;
      const length = Number(response.headers.get("content-length"));
      imageBytes += Number.isFinite(length) && length > 0 ? length : (await response.blob()).size;
      imageCount++;
    }
  }
  return { imageCount, imageBytes };
}

/** Estimates stored payload sizes; counts each memo once even when several views contain it. */
export async function measureReadingCopy(user: string) {
  if (!(await copyIsUsable())) throw new Error("Reading copy is closed until its clearing finishes");
  const since = clearings;
  const [views, snapshots, images] = await Promise.all([
    withStore<StoredView[]>(VIEWS_STORE, "readonly", (store) => store.getAll()),
    withStore<StoredSnapshot[]>(SNAPSHOT_STORE, "readonly", (store) => store.getAll()),
    measureImages(),
  ]);
  if (user !== viewUser || since !== clearings || snapshots?.some((s) => s.kind === "account" && s.user !== user)) {
    throw new Error("Reading copy changed while measuring");
  }
  const memos = new Set<string>();
  const comments = new Set<string>();
  const encoder = new TextEncoder();
  // IndexedDB has no per-store byte counter. Estimate the UTF-8 record size,
  // including repeated list entries and metadata, separately from unique counts.
  const recordBytes = (value: unknown) => {
    const json = JSON.stringify(value, (_, field) => {
      if (field instanceof Map) return Array.from(field.entries());
      return typeof field === "bigint" ? field.toString() : field;
    });
    return encoder.encode(json).byteLength;
  };
  let dataBytes = 0;
  for (const snapshot of snapshots ?? []) dataBytes += recordBytes(snapshot);
  for (const view of views ?? []) {
    if (view.user !== user) continue;
    dataBytes += recordBytes(view);
    if (view.key[0] !== "memos" || !isFresh(view.updatedAt) || !isCurrent(view)) continue;
    for (const memo of memosInQueryData(view.data)) {
      if (memo?.name?.startsWith(memoNamePrefix)) (memo.parent ? comments : memos).add(memo.name);
    }
  }
  return { dataBytes, memoCount: memos.size, commentCount: comments.size, ...images };
}

// The worker takes the same lock while obtaining a handle. A deletion cannot fall
// between its existence check and open(), which would recreate the cache.
async function setImageCacheEnabled(enabled: boolean): Promise<void> {
  const change = async () => {
    if (enabled && isReadingCopyEnabled()) await caches.open(IMAGE_CACHE);
    else await caches.delete(IMAGE_CACHE);
  };
  if (navigator.locks) await navigator.locks.request(IMAGE_CACHE, change);
  else await change();
}

/**
 * Turns the image cache on or off to match the reading copy. The service worker fills the
 * cache only while it exists, so creating and deleting it here is the whole switch.
 */
export async function syncImageCache(signedIn: boolean): Promise<void> {
  if (typeof caches === "undefined") return;
  try {
    await setImageCacheEnabled(signedIn);
  } catch {
    // No Cache Storage here.
  }
}

/**
 * Deletes the whole reading copy: the snapshots, the views and the images. The app shell,
 * which holds no user data, and the outbox, which holds what the server does not have, stay.
 */
export function clearReadingCopy(): Promise<void> {
  return runClearing(false);
}

/**
 * Clears the copy. `recovering` finishes a clearing that was announced before and left
 * undone: it voids nothing new, so work that waited for it goes ahead on the emptied copy.
 */
async function runClearing(recovering: boolean): Promise<void> {
  if (!recovering) {
    clearings++;
    // The other tabs hold the same copy. Their reads and writes under way must not bring it back.
    getClearingChannel()?.postMessage("cleared");
  }
  markClearing(true);
  for (const { timer } of pendingWrites.values()) clearTimeout(timer);
  pendingWrites.clear();
  // Each part by itself: one that cannot be cleared must not keep the others from being
  // cleared. Where there is no database or no cache storage, nothing was kept there.
  const hasDatabase = typeof indexedDB !== "undefined";
  const work = Promise.allSettled([
    hasDatabase ? withStore(VIEWS_STORE, "readwrite", (store) => store.clear()) : undefined,
    hasDatabase ? withStore(SNAPSHOT_STORE, "readwrite", (store) => store.clear()) : undefined,
    typeof caches !== "undefined" ? setImageCacheEnabled(false) : undefined,
  ]);
  clearingsUnderWay.add(work);
  const results = await work;
  clearingsUnderWay.delete(work);
  if (!results.every((result) => result.status === "fulfilled")) clearingFailed = true;
  // The mark comes off only once no clearing is under way and none of them failed: one
  // that succeeded must not take it off for another that did not. Otherwise it stays, and
  // the copy stays closed until a later try succeeds.
  if (clearingsUnderWay.size === 0) {
    if (!clearingFailed) markClearing(false);
    clearingFailed = false;
  }
  noteCopyChanged();
}

/** Test seam: forgets everything held in memory, as a fresh page load would. */
export function resetReadingCopyForTests() {
  recovery = undefined;
  clearingsUnderWay.clear();
  clearingFailed = false;
  writesSinceTrim = 0;
  changeListeners.clear();
  viewUser = undefined;
  heldInstance = undefined;
  lastInstance = undefined;
  restoring = 0;
  for (const { timer } of pendingWrites.values()) clearTimeout(timer);
  pendingWrites.clear();
}
