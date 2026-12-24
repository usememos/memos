import "fake-indexeddb/auto";
import { create } from "@bufbuild/protobuf";
import { timestampDate, timestampFromDate } from "@bufbuild/protobuf/wkt";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OUTBOX_STORE, withStore } from "@/lib/offline/db";
import { newResourceId } from "@/lib/offline/ids";
import {
  decodeOutboxRequest,
  discardOutboxForUser,
  discardOutboxRecord,
  enqueueMemo,
  getOutboxItems,
  getPendingMemo,
  isOutboxAvailable,
  loadOutbox,
  markOutboxFile,
  nextQueuedRecord,
  OTHER_USER_RETENTION_MS,
  readOutboxFile,
  rejectOutboxRecord,
  removeOutboxRecord,
  renewOutboxRecordId,
  resetOutboxForTests,
  retryOutboxRecord,
  setOutboxUser,
  subscribeOutbox,
  updateQueuedMemo,
} from "@/lib/offline/outbox";
import { AttachmentSchema, UploadAttachmentSpecSchema } from "@/types/proto/api/attachment_service_pb";
import { CreateMemoRequestSchema, MemoSchema, Visibility } from "@/types/proto/api/memo_service_pb";

const requestFor = (content: string) =>
  create(CreateMemoRequestSchema, { memo: create(MemoSchema, { content, visibility: Visibility.PRIVATE }) });

/** What a page reload does: the memory is gone, the database is not. */
const reload = async (user: string | undefined = "users/alice") => {
  resetOutboxForTests();
  await loadOutbox();
  setOutboxUser(user);
};

describe("outbox", () => {
  beforeEach(async () => {
    // A fresh database per test.
    vi.stubGlobal("indexedDB", new IDBFactory());
    const { closeOfflineDatabaseForTests } = await import("@/lib/offline/db");
    closeOfflineDatabaseForTests();
    await reload();
  });

  it("makes IDs in the format the server accepts for memo_id", () => {
    const id = newResourceId();
    expect(id).toMatch(/^[a-zA-Z0-9]([a-zA-Z0-9-]{0,34}[a-zA-Z0-9])?$/);
    expect(id).toHaveLength(22);
    expect(newResourceId()).not.toBe(id);
  });

  it("is available once the database has been read", () => {
    expect(isOutboxAvailable()).toBe(true);
  });

  it("stores a memo with its ID, its author and the time it was written", async () => {
    const before = Date.now();
    const memo = await enqueueMemo(requestFor("Buy milk"), "users/alice");

    expect(memo.name).toMatch(/^memos\/[a-zA-Z0-9]{22}$/);
    expect(memo.creator).toBe("users/alice");
    expect(memo.content).toBe("Buy milk");
    expect(timestampDate(memo.createTime!).getTime()).toBeGreaterThanOrEqual(before - 1000);

    const [item] = getOutboxItems();
    expect(item.record.state).toBe("queued");
    // The request carries the ID, so the server can answer a retry with AlreadyExists.
    expect(decodeOutboxRequest(item.record).memoId).toBe(item.record.id);
    expect(memo.name).toBe(`memos/${item.record.id}`);
  });

  it("derives tags for local display without putting them in the request", async () => {
    const memo = await enqueueMemo(requestFor("#work/client and `#code`"), "users/alice");
    expect(memo.tags).toEqual(["work", "work/client"]);
    expect(decodeOutboxRequest(getOutboxItems()[0].record).memo?.tags).toEqual([]);
    await reload();
    expect(getPendingMemo(memo.name)?.tags).toEqual(["work", "work/client"]);
  });

  it("keeps a time the memo already had, such as a day chosen on the calendar", async () => {
    const chosen = timestampFromDate(new Date("2026-03-01T09:00:00Z"));
    const request = create(CreateMemoRequestSchema, { memo: create(MemoSchema, { content: "Trip", createTime: chosen }) });

    const memo = await enqueueMemo(request, "users/alice");

    expect(timestampDate(memo.createTime!).toISOString()).toBe("2026-03-01T09:00:00.000Z");
  });

  it("survives a reload, in the order the memos were written", async () => {
    await enqueueMemo(requestFor("first"), "users/alice");
    await enqueueMemo(requestFor("second"), "users/alice");
    await enqueueMemo(requestFor("third"), "users/alice");

    await reload();

    expect(getOutboxItems().map((item) => item.memo.content)).toEqual(["first", "second", "third"]);
    expect(decodeOutboxRequest(nextQueuedRecord()!).memo?.content).toBe("first");
  });

  it("shows and sends only the signed-in user's memos", async () => {
    await enqueueMemo(requestFor("alice's"), "users/alice");
    await enqueueMemo(requestFor("bob's"), "users/bob");

    expect(getOutboxItems().map((item) => item.memo.content)).toEqual(["alice's"]);

    // Another user signs in on the same browser: the first user's memo stays stored and hidden.
    setOutboxUser("users/bob");
    expect(getOutboxItems().map((item) => item.memo.content)).toEqual(["bob's"]);
    expect(nextQueuedRecord()?.user).toBe("users/bob");

    setOutboxUser(undefined);
    expect(getOutboxItems()).toEqual([]);
    expect(nextQueuedRecord()).toBeUndefined();
  });

  it("answers a pending memo by name, and nothing else", async () => {
    const memo = await enqueueMemo(requestFor("pending"), "users/alice");

    expect(getPendingMemo(memo.name)?.content).toBe("pending");
    expect(getPendingMemo("memos/someone-elses")).toBeUndefined();
  });

  it("sets a refused memo aside and lets the next one go", async () => {
    const refused = await enqueueMemo(requestFor("too long"), "users/alice");
    await enqueueMemo(requestFor("fine"), "users/alice");
    const refusedId = refused.name.slice("memos/".length);

    await rejectOutboxRecord(refusedId, { code: 3, message: "content too long" });

    const [first] = getOutboxItems();
    expect(first.record.state).toBe("rejected");
    expect(first.record.lastError?.message).toBe("content too long");
    expect(decodeOutboxRequest(nextQueuedRecord()!).memo?.content).toBe("fine");

    // Retry puts it back at its original place, ahead of the later memo.
    await retryOutboxRecord(refusedId);
    expect(decodeOutboxRequest(nextQueuedRecord()!).memo?.content).toBe("too long");
    expect(getOutboxItems()[0].record.lastError).toBeUndefined();
  });

  it("gives a record a new ID without changing its content or its place", async () => {
    const memo = await enqueueMemo(requestFor("collided"), "users/alice");
    await enqueueMemo(requestFor("later"), "users/alice");
    const oldId = memo.name.slice("memos/".length);

    await renewOutboxRecordId(oldId);

    const [first, second] = getOutboxItems();
    expect(first.record.id).not.toBe(oldId);
    expect(first.memo.content).toBe("collided");
    expect(decodeOutboxRequest(first.record).memoId).toBe(first.record.id);
    expect(second.memo.content).toBe("later");
    expect(getPendingMemo(memo.name)).toBeUndefined();
  });

  describe("comments", () => {
    const commentOn = (parent: string, content: string) =>
      enqueueMemo(create(CreateMemoRequestSchema, { memo: create(MemoSchema, { content, parent }) }), "users/alice");
    const idOf = (memo: { name: string }) => memo.name.slice("memos/".length);

    it("keeps the memo a comment is on, so it shows under it and is sent with it", async () => {
      const comment = await commentOn("memos/saved-on-server", "a comment");

      expect(comment.parent).toBe("memos/saved-on-server");
      expect(getOutboxItems()[0].record.parent).toBe("memos/saved-on-server");
      expect(decodeOutboxRequest(getOutboxItems()[0].record).memo?.parent).toBe("memos/saved-on-server");
    });

    it("holds a comment while the memo it is on has been refused", async () => {
      const parent = await enqueueMemo(requestFor("parent"), "users/alice");
      await commentOn(parent.name, "comment on a queued memo");
      await enqueueMemo(requestFor("unrelated"), "users/alice");

      // The parent is older, so it goes first by order alone.
      expect(decodeOutboxRequest(nextQueuedRecord()!).memo?.content).toBe("parent");

      await rejectOutboxRecord(idOf(parent), { code: 3, message: "refused" });
      // The comment cannot be sent without its parent; the memo behind it still goes.
      expect(decodeOutboxRequest(nextQueuedRecord()!).memo?.content).toBe("unrelated");

      await retryOutboxRecord(idOf(parent));
      expect(decodeOutboxRequest(nextQueuedRecord()!).memo?.content).toBe("parent");
    });

    it("discards the comments queued on a memo with it", async () => {
      const parent = await enqueueMemo(requestFor("parent"), "users/alice");
      const comment = await commentOn(parent.name, "comment");
      await commentOn(comment.name, "reply to the comment");
      await enqueueMemo(requestFor("unrelated"), "users/alice");

      await discardOutboxRecord(idOf(parent));

      expect(getOutboxItems().map((item) => item.memo.content)).toEqual(["unrelated"]);
    });

    it("leaves comments in place when their parent is sent", async () => {
      const parent = await enqueueMemo(requestFor("parent"), "users/alice");
      await commentOn(parent.name, "comment");

      await removeOutboxRecord(idOf(parent));

      expect(getOutboxItems().map((item) => item.memo.content)).toEqual(["comment"]);
      expect(nextQueuedRecord()?.parent).toBe(parent.name);
    });

    it("moves comments to the parent's new name when the parent takes a new ID", async () => {
      const parent = await enqueueMemo(requestFor("parent"), "users/alice");
      await commentOn(parent.name, "comment");

      await renewOutboxRecordId(idOf(parent));

      const [renewed, comment] = getOutboxItems();
      expect(renewed.memo.name).not.toBe(parent.name);
      expect(comment.memo.parent).toBe(renewed.memo.name);
      expect(decodeOutboxRequest(comment.record).memo?.parent).toBe(renewed.memo.name);
    });
  });

  describe("editing a queued memo", () => {
    const idOf = (memo: { name: string }) => memo.name.slice("memos/".length);
    const fileOf = (id: string, text: string) => ({
      id,
      spec: create(UploadAttachmentSpecSchema, { attachmentId: id, totalSize: BigInt(text.length) }),
      blob: new Blob([text], { type: "text/plain" }),
    });
    const listed = (id: string) => create(AttachmentSchema, { name: `attachments/${id}`, filename: `${id}.txt` });

    it("rewrites the stored request, keeping its ID, its place and its time", async () => {
      const first = await enqueueMemo(requestFor("first draft"), "users/alice");
      await enqueueMemo(requestFor("later"), "users/alice");

      const edited = await updateQueuedMemo(idOf(first), { content: "second draft", visibility: Visibility.PUBLIC }, [
        "content",
        "visibility",
      ]);

      expect(edited?.name).toBe(first.name);
      expect(edited?.content).toBe("second draft");
      expect(edited?.visibility).toBe(Visibility.PUBLIC);
      expect(edited?.createTime).toEqual(first.createTime);
      expect(getOutboxItems().map((item) => item.memo.content)).toEqual(["second draft", "later"]);
      await reload();
      expect(getOutboxItems()[0].memo.content).toBe("second draft");
      expect(decodeOutboxRequest(getOutboxItems()[0].record).memoId).toBe(idOf(first));
    });

    it("changes only the fields named in the mask", async () => {
      const memo = await enqueueMemo(requestFor("unchanged"), "users/alice");

      const edited = await updateQueuedMemo(idOf(memo), { content: "ignored", pinned: true }, ["pinned"]);

      expect(edited?.content).toBe("unchanged");
      expect(edited?.pinned).toBe(true);
    });

    it("puts a refused memo back in the queue", async () => {
      const memo = await enqueueMemo(requestFor("too long, too long"), "users/alice");
      await rejectOutboxRecord(idOf(memo), { code: 3, message: "content too long" });

      await updateQueuedMemo(idOf(memo), { content: "short" }, ["content"]);

      const [item] = getOutboxItems();
      expect(item.record.state).toBe("queued");
      expect(item.record.lastError).toBeUndefined();
      expect(item.record.attempts).toBe(0);
    });

    it("drops the bytes of a file taken off the memo and stores a file added to it", async () => {
      const request = create(CreateMemoRequestSchema, { memo: create(MemoSchema, { content: "files", attachments: [listed("fileA")] }) });
      const memo = await enqueueMemo(request, "users/alice", [fileOf("fileA", "aaa")]);
      expect((await readOutboxFile("fileA"))?.size).toBe(3);

      await updateQueuedMemo(idOf(memo), { attachments: [listed("fileB")] }, ["attachments"], [fileOf("fileB", "bbbbb")]);

      expect(await readOutboxFile("fileA")).toBeUndefined();
      expect((await readOutboxFile("fileB"))?.size).toBe(5);
      expect(getOutboxItems()[0].record.files?.map((file) => [file.id, file.state])).toEqual([["fileB", "stored"]]);
      expect(getOutboxItems()[0].memo.attachments.map((attachment) => attachment.name)).toEqual(["attachments/fileB"]);
    });

    it("answers undefined for a memo that is not in the outbox", async () => {
      expect(await updateQueuedMemo("missing", { content: "x" }, ["content"])).toBeUndefined();
    });
  });

  describe("another user's unsent memos", () => {
    it("are deleted once they have waited past the retention time, and kept until then", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
        await enqueueMemo(requestFor("bob's old memo"), "users/bob");
        vi.setSystemTime(new Date("2026-01-20T00:00:00Z"));
        await enqueueMemo(requestFor("bob's recent memo"), "users/bob");

        // 31 days after the first, 12 after the second.
        vi.setSystemTime(new Date(new Date("2026-01-01T00:00:00Z").getTime() + OTHER_USER_RETENTION_MS + 24 * 60 * 60 * 1000));
        await reload("users/alice");
        await vi.waitFor(async () => {
          setOutboxUser("users/bob");
          expect(getOutboxItems().map((item) => item.memo.content)).toEqual(["bob's recent memo"]);
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("are deleted when the user is known before the outbox has loaded, as the app starts", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
        await enqueueMemo(requestFor("bob's old memo"), "users/bob");
        vi.setSystemTime(new Date(new Date("2026-01-01T00:00:00Z").getTime() + OTHER_USER_RETENTION_MS + 24 * 60 * 60 * 1000));

        // The app sets the user first and reads the outbox afterwards.
        resetOutboxForTests();
        setOutboxUser("users/alice");
        await loadOutbox();
        await vi.waitFor(() => {
          setOutboxUser("users/bob");
          expect(getOutboxItems()).toEqual([]);
          setOutboxUser("users/alice");
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("are discarded for the user who signs out, and nobody else's", async () => {
      await enqueueMemo(requestFor("alice's"), "users/alice");
      await enqueueMemo(requestFor("bob's"), "users/bob");

      await discardOutboxForUser("users/alice");

      expect(getOutboxItems()).toEqual([]);
      setOutboxUser("users/bob");
      expect(getOutboxItems().map((item) => item.memo.content)).toEqual(["bob's"]);
    });
  });

  it("removes a memo for good and tells subscribers", async () => {
    const memo = await enqueueMemo(requestFor("discard me"), "users/alice");
    const listener = vi.fn();
    subscribeOutbox(listener);

    await removeOutboxRecord(memo.name.slice("memos/".length));

    expect(listener).toHaveBeenCalled();
    expect(getOutboxItems()).toEqual([]);
    await reload();
    expect(getOutboxItems()).toEqual([]);
  });

  describe("a status written while the memo changed elsewhere", () => {
    const blob = new Blob(["bytes"], { type: "text/plain" });
    const fileSpec = (id: string) => create(UploadAttachmentSpecSchema, { attachmentId: id, totalSize: BigInt(blob.size) });
    const withFile = (content: string, fileId: string) =>
      enqueueMemo(
        create(CreateMemoRequestSchema, {
          memo: create(MemoSchema, { content, attachments: [create(AttachmentSchema, { name: `attachments/${fileId}` })] }),
        }),
        "users/alice",
        [{ id: fileId, spec: fileSpec(fileId), blob }],
      );
    /** What another tab does when it saves an edit: the database changes, this tab's memory does not. */
    const editElsewhere = async (id: string, content: string) => {
      const stored = getOutboxItems().find((item) => item.record.id === id)?.record;
      const request = create(CreateMemoRequestSchema, {
        ...decodeOutboxRequest(stored!),
        memo: { ...decodeOutboxRequest(stored!).memo!, content },
      });
      const { toBinary } = await import("@bufbuild/protobuf");
      await withStore(OUTBOX_STORE, "readwrite", (store) => store.put({ ...stored, request: toBinary(CreateMemoRequestSchema, request) }));
    };

    it("keeps the newer text when a file's progress is recorded", async () => {
      const memo = await withFile("first text", "file00000000000000000a");
      const id = memo.name.slice("memos/".length);
      await editElsewhere(id, "edited in another tab");

      await markOutboxFile(id, "file00000000000000000a", "uploaded");

      const [item] = getOutboxItems();
      expect(item.memo.content).toBe("edited in another tab");
      expect(item.record.files?.[0].state).toBe("uploaded");
      await reload();
      expect(getOutboxItems()[0].memo.content).toBe("edited in another tab");
    });

    it("applies an edit to the text another tab saved, changing only what the edit names", async () => {
      const memo = await enqueueMemo(requestFor("first text"), "users/alice");
      const id = memo.name.slice("memos/".length);
      await editElsewhere(id, "edited in another tab");

      // This tab has not heard of that edit, and changes the audience only.
      const edited = await updateQueuedMemo(id, { visibility: Visibility.PUBLIC }, ["visibility"]);

      expect(edited?.content).toBe("edited in another tab");
      expect(edited?.visibility).toBe(Visibility.PUBLIC);
      await reload();
      expect(getOutboxItems()[0].memo.content).toBe("edited in another tab");
    });

    it("does not bring back a memo that was sent elsewhere while it was being edited", async () => {
      const memo = await enqueueMemo(requestFor("already sent"), "users/alice");
      const id = memo.name.slice("memos/".length);
      // Another tab sent it and removed it; this tab's memory still has it.
      await withStore(OUTBOX_STORE, "readwrite", (store) => store.delete(id));

      expect(await updateQueuedMemo(id, { content: "too late" }, ["content"])).toBeUndefined();

      await reload();
      expect(getOutboxItems()).toEqual([]);
    });

    it("gives a memo a new ID from the text another tab saved", async () => {
      const memo = await enqueueMemo(requestFor("first text"), "users/alice");
      const id = memo.name.slice("memos/".length);
      await editElsewhere(id, "edited in another tab");

      await renewOutboxRecordId(id);

      const [item] = getOutboxItems();
      expect(item.record.id).not.toBe(id);
      expect(item.memo.content).toBe("edited in another tab");
    });

    it("does not bring back a memo that was discarded elsewhere when its ID is renewed", async () => {
      const memo = await enqueueMemo(requestFor("discarded elsewhere"), "users/alice");
      const id = memo.name.slice("memos/".length);
      await withStore(OUTBOX_STORE, "readwrite", (store) => store.delete(id));

      await renewOutboxRecordId(id);

      expect(getOutboxItems()).toEqual([]);
      await reload();
      expect(getOutboxItems()).toEqual([]);
    });

    it("does not set a memo aside for a request it has moved on from", async () => {
      const memo = await enqueueMemo(requestFor("refused as written"), "users/alice");
      const id = memo.name.slice("memos/".length);
      const sent = getOutboxItems()[0].record.request;
      await updateQueuedMemo(id, { content: "fixed since" }, ["content"]);

      await rejectOutboxRecord(id, { code: 3, message: "content is not acceptable" }, sent);

      expect(getOutboxItems()[0].record.state).toBe("queued");
      expect(getOutboxItems()[0].memo.content).toBe("fixed since");
    });

    it("keeps a memo's file when the file meant to replace it cannot be stored", async () => {
      const memo = await withFile("with a file", "file00000000000000000a");
      const id = memo.name.slice("memos/".length);
      const unreadable = { size: 3, type: "text/plain", arrayBuffer: () => Promise.reject(new Error("disk full")) } as unknown as Blob;
      const replacement = create(AttachmentSchema, { name: "attachments/file00000000000000000b" });

      await expect(
        updateQueuedMemo(
          id,
          { attachments: [replacement] },
          ["attachments"],
          [{ id: "file00000000000000000b", spec: fileSpec("file00000000000000000b"), blob: unreadable }],
        ),
      ).rejects.toThrow("disk full");

      // The stored memo is the one from before the edit, and its file is still there to send.
      expect(getOutboxItems()[0].record.files?.map((file) => file.id)).toEqual(["file00000000000000000a"]);
      expect((await readOutboxFile("file00000000000000000a"))?.size).toBe(blob.size);
    });
  });

  it("reads the database again after a start that could not", async () => {
    const working = indexedDB;
    await enqueueMemo(requestFor("written before"), "users/alice");
    vi.stubGlobal("indexedDB", undefined);
    const { closeOfflineDatabaseForTests } = await import("@/lib/offline/db");
    closeOfflineDatabaseForTests();
    await reload();
    expect(isOutboxAvailable()).toBe(false);

    // The database can be opened again, as when the tab that blocked it has closed.
    vi.stubGlobal("indexedDB", working);
    await loadOutbox();

    expect(isOutboxAvailable()).toBe(true);
    expect(getOutboxItems().map((item) => item.memo.content)).toEqual(["written before"]);
  });

  it("counts as unavailable when the browser has no database", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const { closeOfflineDatabaseForTests } = await import("@/lib/offline/db");
    closeOfflineDatabaseForTests();

    await reload();

    expect(isOutboxAvailable()).toBe(false);
    expect(getOutboxItems()).toEqual([]);
  });
});
