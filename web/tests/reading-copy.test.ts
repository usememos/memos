import "fake-indexeddb/auto";
import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { QueryClient } from "@tanstack/react-query";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEVICE_PREFERENCES_KEY } from "@/hooks/useDevicePreferences";
import { closeOfflineDatabaseForTests, SNAPSHOT_STORE, withStore } from "@/lib/offline/db";
import { enqueueMemo, loadOutbox, resetOutboxForTests, setOutboxUser } from "@/lib/offline/outbox";
import {
  canKeepReadingCopy,
  clearReadingCopy,
  forgetUnavailableMemo,
  isReadingCopyEnabled,
  isStoredQuery,
  loadSnapshot,
  measureReadingCopy,
  noteClearingElsewhere,
  READING_COPY_MAX_AGE_MS,
  resetReadingCopyForTests,
  saveSnapshot,
  setReadingCopyUser,
  startViewStore,
  subscribeReadingCopy,
  trimViews,
  updateSnapshotTags,
} from "@/lib/offline/reading-copy";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";
import { CreateMemoRequestSchema, ListMemosResponseSchema, MemoSchema } from "@/types/proto/api/memo_service_pb";
import { UserSetting_TagsSettingSchema } from "@/types/proto/api/user_service_pb";

const ALICE = "users/alice";
const LIST_KEY = ["memos", "list", { filter: 'creator == "users/alice"', pageSize: 16 }];

const setSecureContext = (value: boolean) => Object.defineProperty(window, "isSecureContext", { value, configurable: true });

/** A list as the server returns it, with the field types a plain JSON store would lose. */
const listResponse = () =>
  create(ListMemosResponseSchema, {
    memos: [
      create(MemoSchema, {
        name: "memos/one",
        content: "kept offline",
        createTime: timestampFromDate(new Date("2026-11-29T08:00:00Z")),
        attachments: [create(AttachmentSchema, { name: "attachments/a", filename: "a.png", size: 123456789012n })],
      }),
    ],
  });

/** A fresh page: an empty query cache, wired to the reading copy. */
const openApp = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const stop = startViewStore(queryClient);
  return { queryClient, stop };
};

/** Lets the debounced write run and the database settle. */
const settle = async () => {
  await vi.advanceTimersByTimeAsync(600);
  await vi.waitFor(async () => undefined);
};

describe("reading copy", () => {
  let stops: Array<() => void> = [];
  const open = () => {
    const app = openApp();
    stops.push(app.stop);
    return app.queryClient;
  };

  beforeEach(async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    closeOfflineDatabaseForTests();
    resetReadingCopyForTests();
    resetOutboxForTests();
    localStorage.clear();
    setSecureContext(true);
    setReadingCopyUser(ALICE);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-11-29T10:00:00Z"));
  });

  afterEach(() => {
    for (const stop of stops) stop();
    stops = [];
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  describe("what is kept", () => {
    it("keeps what a signed-in user reads, and nothing an administrator alone sees", () => {
      expect(isStoredQuery(["memos", "list", {}])).toBe(true);
      expect(isStoredQuery(["memos", "detail", "memos/one"])).toBe(true);
      expect(isStoredQuery(["users", "current"])).toBe(true);
      expect(isStoredQuery(["users", "stats", "users/alice"])).toBe(true);
      expect(isStoredQuery(["spaces", "list", ALICE])).toBe(true);
      expect(isStoredQuery(["attachments", "list", {}])).toBe(true);

      expect(isStoredQuery(["users", "detail", "users/bob"])).toBe(true);
      expect(isStoredQuery(["users", "stats", "usage", ALICE])).toBe(true);
      expect(isStoredQuery(["spaces", "space", ALICE, "spaces/one"])).toBe(true);
      expect(isStoredQuery(["spaces", "space", ALICE, "spaces/one", "members"])).toBe(true);

      // The instance's member list, which only an administrator can read, has the bare root as its key.
      expect(isStoredQuery(["users"])).toBe(false);
      expect(isStoredQuery(["users", "settings", ALICE])).toBe(false);
      // Invitations are a manager's view, and hold other people's names.
      expect(isStoredQuery(["spaces", "space", ALICE, "spaces/one", "invitations"])).toBe(false);
      expect(isStoredQuery(["spaces", "user-invitations", ALICE])).toBe(false);
      // A key nobody has decided about is left out.
      expect(isStoredQuery(["users", "something-new"])).toBe(false);
      expect(isStoredQuery(["users", "stats", "all", {}])).toBe(false);
      expect(isStoredQuery(["users", "notifications"])).toBe(false);
      expect(isStoredQuery(["instance", "settings"])).toBe(false);
      expect(isStoredQuery(["memo-shares", "memos/one"])).toBe(false);
    });

    it("counts distinct memos and comments across stored views and clears the usage with the copy", async () => {
      const client = open();
      const list = listResponse();
      const [memo] = list.memos;
      const comment = create(MemoSchema, { name: "memos/reply", parent: memo.name, content: "reply" });
      client.setQueryData(LIST_KEY, { pages: [list, { memos: [memo, comment] }], pageParams: ["", "next"] });
      client.setQueryData(["memos", "detail", memo.name], memo);
      client.setQueryData(["memos", "calendar"], [comment]);
      await settle();

      const usage = await measureReadingCopy(ALICE);
      expect(usage).toMatchObject({ memoCount: 1, commentCount: 1, imageCount: 0, imageBytes: 0 });
      expect(usage.dataBytes).toBeGreaterThan(0);
      // Batched profile views store a Map rather than a plain object.
      client.setQueryData(["users", "byNames", ["users/bob"]], new Map([["users/bob", { description: "x".repeat(2048) }]]));
      await settle();
      expect((await measureReadingCopy(ALICE)).dataBytes).toBeGreaterThan(usage.dataBytes + 2048);
      await expect(measureReadingCopy("users/bob")).rejects.toThrow();
      // A page showing the figures hears of every write and clearing, until it stops listening.
      const changed = vi.fn();
      const unsubscribe = subscribeReadingCopy(changed);
      client.setQueryData(["memos", "detail", comment.name], comment);
      await settle();
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
      await clearReadingCopy();
      expect(changed).toHaveBeenCalledTimes(2);
      expect(await measureReadingCopy(ALICE)).toMatchObject({ dataBytes: 0, memoCount: 0, commentCount: 0 });
      unsubscribe();
      await clearReadingCopy();
      expect(changed).toHaveBeenCalledTimes(2);
    });

    it("counts cached image entries, including responses without a length, and never creates a missing cache", async () => {
      const cache = {
        keys: async () => ["thumbnail", "original"],
        match: async (key: string) =>
          key === "thumbnail" ? new Response("abc", { headers: { "Content-Length": "3" } }) : new Response("image"),
      };
      const storage = { has: vi.fn().mockResolvedValue(true), open: vi.fn().mockResolvedValue(cache) };
      vi.stubGlobal("caches", storage);
      vi.stubGlobal("navigator", { locks: { request: (_name: string, _options: unknown, read: () => Promise<unknown>) => read() } });
      expect(await measureReadingCopy(ALICE)).toMatchObject({ imageCount: 2, imageBytes: 8 });
      storage.has.mockResolvedValue(false);
      expect(await measureReadingCopy(ALICE)).toMatchObject({ imageCount: 0, imageBytes: 0 });
      expect(storage.open).toHaveBeenCalledTimes(1);
    });

    it("is only possible in a secure context, and only while the device switch is on", () => {
      expect(isReadingCopyEnabled()).toBe(true);

      localStorage.setItem(DEVICE_PREFERENCES_KEY, JSON.stringify({ keepOnDevice: false }));
      expect(canKeepReadingCopy()).toBe(true);
      expect(isReadingCopyEnabled()).toBe(false);

      localStorage.clear();
      setSecureContext(false);
      expect(canKeepReadingCopy()).toBe(false);
      expect(isReadingCopyEnabled()).toBe(false);
    });
  });

  describe("views", () => {
    it("gives a view its last data back after a reload, with every field intact", async () => {
      const first = open();
      first.setQueryData(LIST_KEY, listResponse());
      await settle();

      // A reload: nothing in memory. The view is asked for with no server to answer.
      const second = open();
      void second.prefetchQuery({ queryKey: LIST_KEY, queryFn: () => new Promise(() => undefined) });
      await vi.waitFor(() => expect(second.getQueryData(LIST_KEY)).toBeDefined());

      const restored = second.getQueryData<ReturnType<typeof listResponse>>(LIST_KEY)!;
      expect(restored.memos[0].content).toBe("kept offline");
      // A bigint and a timestamp survive, which they would not through JSON.
      expect(restored.memos[0].attachments[0].size).toBe(123456789012n);
      expect(restored.memos[0].createTime?.seconds).toBe(BigInt(Date.parse("2026-11-29T08:00:00Z") / 1000));
      // It keeps the time it was fetched, so it counts as stale and is refreshed when possible.
      expect(second.getQueryState(LIST_KEY)?.dataUpdatedAt).toBe(first.getQueryState(LIST_KEY)?.dataUpdatedAt);
    });

    it("removes a deleted memo from unmounted details, lookups and paginated lists", async () => {
      const first = open();
      const memo = listResponse().memos[0];
      const detail = ["memos", "detail", memo.name];
      const lookup = ["memos", "lookup", memo.name];
      first.setQueryData(detail, memo);
      first.setQueryData(lookup, memo);
      first.setQueryData(LIST_KEY, { pages: [listResponse()], pageParams: [""] });
      await settle();
      first.clear();
      await forgetUnavailableMemo(first, memo.name);
      const second = open();
      for (const key of [detail, lookup, LIST_KEY]) {
        void second.prefetchQuery({ queryKey: key, queryFn: () => new Promise(() => undefined) });
      }
      await vi.waitFor(() => expect(second.getQueryData(detail)).toBeNull());
      expect(second.getQueryData(lookup)).toBeNull();
      expect(second.getQueryData(LIST_KEY)).toMatchObject({ pages: [{ memos: [] }] });
    });

    it("does not overwrite data the server has already answered with", async () => {
      const first = open();
      first.setQueryData(LIST_KEY, listResponse());
      await settle();

      const second = open();
      const fresh = create(ListMemosResponseSchema, {
        memos: [create(MemoSchema, { name: "memos/one", content: "fresh from the server" })],
      });
      await second.fetchQuery({ queryKey: LIST_KEY, queryFn: async () => fresh });
      await settle();

      expect(second.getQueryData<typeof fresh>(LIST_KEY)?.memos[0].content).toBe("fresh from the server");
    });

    it("never shows one user's views to another", async () => {
      const first = open();
      first.setQueryData(LIST_KEY, listResponse());
      await settle();

      setReadingCopyUser("users/bob");
      const second = open();
      void second.prefetchQuery({ queryKey: LIST_KEY, queryFn: () => new Promise(() => undefined) });
      await settle();

      expect(second.getQueryData(LIST_KEY)).toBeUndefined();
    });

    it("does not show a view that has not been refreshed within the retention time", async () => {
      const first = open();
      first.setQueryData(LIST_KEY, listResponse());
      await settle();

      vi.setSystemTime(new Date(Date.now() + READING_COPY_MAX_AGE_MS + 60_000));
      const second = open();
      void second.prefetchQuery({ queryKey: LIST_KEY, queryFn: () => new Promise(() => undefined) });
      await settle();
      expect(second.getQueryData(LIST_KEY)).toBeUndefined();

      // And trimming removes it from the disk.
      await trimViews();
      vi.setSystemTime(new Date("2026-11-29T10:00:00Z"));
      const third = open();
      void third.prefetchQuery({ queryKey: LIST_KEY, queryFn: () => new Promise(() => undefined) });
      await settle();
      expect(third.getQueryData(LIST_KEY)).toBeUndefined();
    });

    it("keeps a view the cache has dropped, which happens minutes after its screen is left", async () => {
      const first = open();
      first.setQueryData(LIST_KEY, listResponse());
      await settle();
      first.removeQueries({ queryKey: LIST_KEY });
      await settle();

      const second = open();
      void second.prefetchQuery({ queryKey: LIST_KEY, queryFn: () => new Promise(() => undefined) });
      await vi.waitFor(() => expect(second.getQueryData(LIST_KEY)).toBeDefined());
    });

    it("writes a view as soon as it has data, so a reload right after loading loses nothing", async () => {
      const first = open();
      first.setQueryData(LIST_KEY, listResponse());
      // No time passes on the clock: only the database write itself is awaited.
      await vi.waitFor(async () => undefined);

      const second = open();
      void second.prefetchQuery({ queryKey: LIST_KEY, queryFn: () => new Promise(() => undefined) });
      await vi.waitFor(() => expect(second.getQueryData(LIST_KEY)).toBeDefined());
    });

    it("writes the last change when the page is hidden, without waiting for the timer", async () => {
      const first = open();
      first.setQueryData(LIST_KEY, listResponse());
      const changed = create(ListMemosResponseSchema, {
        memos: [create(MemoSchema, { name: "memos/one", content: "changed a moment later" })],
      });
      first.setQueryData(LIST_KEY, changed);
      window.dispatchEvent(new Event("pagehide"));
      await vi.waitFor(async () => undefined);

      const second = open();
      void second.prefetchQuery({ queryKey: LIST_KEY, queryFn: () => new Promise(() => undefined) });
      await vi.waitFor(() => expect(second.getQueryData<typeof changed>(LIST_KEY)?.memos[0].content).toBe("changed a moment later"));
    });

    it("keeps nothing while the device switch is off", async () => {
      localStorage.setItem(DEVICE_PREFERENCES_KEY, JSON.stringify({ keepOnDevice: false }));
      const first = open();
      first.setQueryData(LIST_KEY, listResponse());
      await settle();

      localStorage.clear();
      const second = open();
      void second.prefetchQuery({ queryKey: LIST_KEY, queryFn: () => new Promise(() => undefined) });
      await settle();
      expect(second.getQueryData(LIST_KEY)).toBeUndefined();
    });

    it("does not keep a memo that is still in the outbox as if the server had shown it", async () => {
      await loadOutbox();
      setOutboxUser(ALICE);
      const pending = await enqueueMemo(create(CreateMemoRequestSchema, { memo: create(MemoSchema, { content: "not sent" }) }), ALICE);
      const key = ["memos", "detail", pending.name];
      const first = open();
      first.setQueryData(key, pending);
      await settle();

      const second = open();
      void second.prefetchQuery({ queryKey: key, queryFn: () => new Promise(() => undefined) });
      await settle();
      expect(second.getQueryData(key)).toBeUndefined();
    });
  });

  describe("snapshots", () => {
    it("patches only an existing snapshot owned by the same account", async () => {
      const tags = create(UserSetting_TagsSettingSchema, { tags: { journal: { blurContent: true } } });
      const account = { currentUser: { name: ALICE }, userGeneralSetting: { locale: "de" } };
      await saveSnapshot("account", ALICE, account);
      await updateSnapshotTags(ALICE, tags);
      await updateSnapshotTags("users/bob", undefined);
      expect(await loadSnapshot("account")).toEqual({ user: ALICE, value: { ...account, userTagsSetting: tags } });
      await clearReadingCopy();
      await updateSnapshotTags(ALICE, tags);
      expect(await loadSnapshot("account")).toBeUndefined();
    });

    it("discards the stale account if saving new tags fails", async () => {
      await saveSnapshot("account", ALICE, { currentUser: { name: ALICE } });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const transaction = vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementationOnce(() => {
        throw new DOMException("No space", "QuotaExceededError");
      });
      try {
        expect(await updateSnapshotTags(ALICE, create(UserSetting_TagsSettingSchema))).toBe(false);
        expect(await loadSnapshot("account")).toBeUndefined();
      } finally {
        transaction.mockRestore();
        warn.mockRestore();
      }
    });

    it("reads a compatible snapshot from a previous build and rejects a different schema", async () => {
      const snapshot = { kind: "account", user: ALICE, savedAt: Date.now(), build: "previous", schema: 1, value: { name: ALICE } };
      await withStore(SNAPSHOT_STORE, "readwrite", (store) => store.put(snapshot));
      expect(await loadSnapshot("account")).toEqual({ user: ALICE, value: { name: ALICE } });
      await withStore(SNAPSHOT_STORE, "readwrite", (store) => store.put({ ...snapshot, schema: 2 }));
      expect(await loadSnapshot("account")).toBeUndefined();
    });

    it("keeps the account the app started with, for a start with no server", async () => {
      await saveSnapshot("account", ALICE, { currentUser: { name: ALICE, username: "alice" } });

      const snapshot = await loadSnapshot<{ currentUser: { name: string } }>("account");

      expect(snapshot?.user).toBe(ALICE);
      expect(snapshot?.value.currentUser.name).toBe(ALICE);
    });

    it("is not handed out when the copy was cleared while it was being read", async () => {
      await saveSnapshot("account", ALICE, { currentUser: { name: ALICE } });

      const reading = loadSnapshot("account");
      // Turned off, or the session ended, before the database answered.
      const clearing = clearReadingCopy();

      expect(await reading).toBeUndefined();
      await clearing;
      expect(await loadSnapshot("account")).toBeUndefined();
    });

    it("is not handed out when another tab cleared the copy while it was being read", async () => {
      await saveSnapshot("account", ALICE, { currentUser: { name: ALICE } });

      const reading = loadSnapshot("account");
      // What this tab does when another tab says it has cleared the copy.
      noteClearingElsewhere();

      expect(await reading).toBeUndefined();
    });

    it("tells the other tabs when it clears the copy", async () => {
      const otherTab = new BroadcastChannel("memos-reading-copy");
      const heard = new Promise<unknown>((resolve) => {
        otherTab.onmessage = (event) => resolve(event.data);
      });

      await clearReadingCopy();

      expect(await heard).toBe("cleared");
      otherTab.close();
    });

    it("finishes a clearing that an earlier page was taken away from", async () => {
      await saveSnapshot("account", ALICE, { currentUser: { name: ALICE } });
      // The page was left, for the sign-in page, before the deletion ended: the mark is still set.
      localStorage.setItem("memos-reading-copy-clearing", "1");
      resetReadingCopyForTests();
      setReadingCopyUser(ALICE);

      expect(await loadSnapshot("account")).toBeUndefined();

      expect(localStorage.getItem("memos-reading-copy-clearing")).toBeNull();
      resetReadingCopyForTests();
      setReadingCopyUser(ALICE);
      expect(await loadSnapshot("account")).toBeUndefined();
    });

    it("stays closed while an unfinished clearing cannot be finished, and opens once it can", async () => {
      await saveSnapshot("account", ALICE, { currentUser: { name: ALICE } });
      localStorage.setItem("memos-reading-copy-clearing", "1");
      resetReadingCopyForTests();
      setReadingCopyUser(ALICE);
      // The image cache cannot be deleted for now, so the clearing cannot finish.
      const deleteCache = vi.fn(() => Promise.reject(new Error("storage is busy")));
      vi.stubGlobal("caches", { delete: deleteCache });

      expect(await loadSnapshot("account")).toBeUndefined();
      // Nothing is added to a copy that is still waiting to be cleared.
      await saveSnapshot("account", ALICE, { currentUser: { name: ALICE } });
      expect(await loadSnapshot("account")).toBeUndefined();
      expect(localStorage.getItem("memos-reading-copy-clearing")).not.toBeNull();

      // The next try can finish it. From then on the copy works as usual.
      deleteCache.mockImplementation(() => Promise.resolve(true) as never);
      expect(await loadSnapshot("account")).toBeUndefined();
      expect(localStorage.getItem("memos-reading-copy-clearing")).toBeNull();
      await saveSnapshot("account", ALICE, { currentUser: { name: ALICE } });
      expect(await loadSnapshot("account")).toBeDefined();
    });

    it("lets a write that waited for an unfinished clearing go ahead afterwards", async () => {
      localStorage.setItem("memos-reading-copy-clearing", "1");
      resetReadingCopyForTests();
      setReadingCopyUser(ALICE);

      await saveSnapshot("account", ALICE, { currentUser: { name: ALICE } });

      expect((await loadSnapshot<{ currentUser: { name: string } }>("account"))?.value.currentUser.name).toBe(ALICE);
    });

    it("keeps the mark when one of two overlapping clearings fails", async () => {
      let finishFirst: () => void = () => undefined;
      const deleteCache = vi
        .fn()
        .mockImplementationOnce(() => new Promise<boolean>((resolve) => (finishFirst = () => resolve(true))))
        .mockImplementationOnce(() => Promise.reject(new Error("storage is busy")));
      vi.stubGlobal("caches", { delete: deleteCache });

      const first = clearReadingCopy();
      const second = clearReadingCopy();
      await second;
      // The first one succeeds, after the second one has failed.
      finishFirst();
      await first;

      expect(localStorage.getItem("memos-reading-copy-clearing")).not.toBeNull();
    });

    it("takes the mark off once a clearing has finished", async () => {
      await clearReadingCopy();

      expect(localStorage.getItem("memos-reading-copy-clearing")).toBeNull();
    });

    it("keeps the instance when another account's copy is cleared for a new account", async () => {
      await saveSnapshot("instance", "", { profile: { version: "1" } });
      await saveSnapshot("account", ALICE, { currentUser: { name: ALICE } });

      // Someone else signs in on this browser: what was kept for alice goes.
      setReadingCopyUser("users/bob");
      await saveSnapshot("account", "users/bob", { currentUser: { name: "users/bob" } });

      expect((await loadSnapshot<{ currentUser: { name: string } }>("account"))?.value.currentUser.name).toBe("users/bob");
      // The instance was not alice's, and is still there for a start with no server.
      await vi.waitFor(async () => expect(await loadSnapshot("instance")).toBeDefined());
    });

    it("is not used once it is older than the retention time", async () => {
      await saveSnapshot("account", ALICE, { currentUser: { name: ALICE } });
      vi.setSystemTime(new Date(Date.now() + READING_COPY_MAX_AGE_MS + 60_000));

      expect(await loadSnapshot("account")).toBeUndefined();
    });

    it("keeps the instance only once a user is known, so a visitor leaves nothing behind", async () => {
      resetReadingCopyForTests();
      await saveSnapshot("instance", "", { profile: { version: "1" } });
      expect(await loadSnapshot("instance")).toBeUndefined();

      setReadingCopyUser(ALICE);
      await settle();
      expect((await loadSnapshot<{ profile: { version: string } }>("instance"))?.value.profile.version).toBe("1");
    });

    it("deletes everything kept for the previous user when another one signs in", async () => {
      const first = open();
      first.setQueryData(LIST_KEY, listResponse());
      await settle();
      await saveSnapshot("account", ALICE, { currentUser: { name: ALICE } });
      await saveSnapshot("instance", "", { profile: { version: "1" } });

      await saveSnapshot("account", "users/bob", { currentUser: { name: "users/bob" } });

      expect((await loadSnapshot<{ currentUser: { name: string } }>("account"))?.user).toBe("users/bob");
      // Alice's views are gone, even for Alice.
      const second = open();
      void second.prefetchQuery({ queryKey: LIST_KEY, queryFn: () => new Promise(() => undefined) });
      await settle();
      expect(second.getQueryData(LIST_KEY)).toBeUndefined();
    });

    it("is neither written nor read while the device switch is off", async () => {
      await saveSnapshot("account", ALICE, { currentUser: { name: ALICE } });
      localStorage.setItem(DEVICE_PREFERENCES_KEY, JSON.stringify({ keepOnDevice: false }));
      expect(await loadSnapshot("account")).toBeUndefined();

      await saveSnapshot("instance", "", { profile: {} });
      localStorage.clear();
      expect(await loadSnapshot("instance")).toBeUndefined();
    });
  });

  it("clears the snapshots and the views together, and leaves the outbox alone", async () => {
    await loadOutbox();
    setOutboxUser(ALICE);
    await enqueueMemo(create(CreateMemoRequestSchema, { memo: create(MemoSchema, { content: "unsent" }) }), ALICE);
    const first = open();
    first.setQueryData(LIST_KEY, listResponse());
    await settle();
    await saveSnapshot("account", ALICE, { currentUser: { name: ALICE } });

    await clearReadingCopy();

    expect(await loadSnapshot("account")).toBeUndefined();
    const second = open();
    void second.prefetchQuery({ queryKey: LIST_KEY, queryFn: () => new Promise(() => undefined) });
    await settle();
    expect(second.getQueryData(LIST_KEY)).toBeUndefined();
    // What the server does not have yet is not part of the reading copy.
    resetOutboxForTests();
    await loadOutbox();
    setOutboxUser(ALICE);
    const { getOutboxItems } = await import("@/lib/offline/outbox");
    expect(getOutboxItems().map((item) => item.memo.content)).toEqual(["unsent"]);
  });
});
