import "fake-indexeddb/auto";
import { create } from "@bufbuild/protobuf";
import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { Code, ConnectError } from "@connectrpc/connect";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

const clients = vi.hoisted(() => ({
  createMemo: vi.fn(),
  getMemo: vi.fn(),
  updateMemo: vi.fn(),
  deleteMemo: vi.fn(),
  getAttachment: vi.fn(),
}));

vi.mock("@/connect", () => ({
  memoServiceClient: {
    createMemo: clients.createMemo,
    getMemo: clients.getMemo,
    updateMemo: clients.updateMemo,
    deleteMemo: clients.deleteMemo,
  },
  attachmentServiceClient: { getAttachment: clients.getAttachment },
}));

import { closeOfflineDatabaseForTests, OUTBOX_STORE, withStore } from "@/lib/offline/db";
import {
  discardOutboxRecord,
  enqueueMemo,
  getOutboxItems,
  loadOutbox,
  markOutboxFile,
  readOutboxFile,
  refreshOutbox,
  resetOutboxForTests,
  retryOutboxRecord,
  setOutboxUser,
  updateQueuedMemo,
} from "@/lib/offline/outbox";
import {
  canRetryUnchanged,
  classifyFailure,
  drainOutbox,
  MAX_UNCLEAR_ATTEMPTS,
  type OutboxSink,
  type OutboxUploader,
  requestOutboxDrain,
  startOutboxDrain,
  syncFailureSentence,
} from "@/lib/offline/outbox-drain";
import { getPendingFileUrl } from "@/lib/offline/pending-files";
import { reportReachable, reportUnreachable, TransportError } from "@/lib/offline/reachability";
import { AttachmentSchema, UploadAttachmentSpecSchema } from "@/types/proto/api/attachment_service_pb";
import {
  type CreateMemoRequest,
  CreateMemoRequestSchema,
  type Memo,
  MemoRelation_Type,
  MemoSchema,
  Visibility,
} from "@/types/proto/api/memo_service_pb";

const ALICE = "users/alice";

const queue = (content: string) => enqueueMemo(create(CreateMemoRequestSchema, { memo: create(MemoSchema, { content }) }), ALICE);

/** The server creating the memo it was asked for, under the ID the request carries. */
const serverCreates = (request: CreateMemoRequest): Memo =>
  ({ ...(request.memo ?? create(MemoSchema)), name: `memos/${request.memoId}`, creator: ALICE }) as Memo;

const noAnswer = () =>
  new ConnectError("Failed to fetch", Code.Unknown, undefined, undefined, new TransportError(new TypeError("Failed to fetch")));

/** The memo as the server holds it after a create whose reply was lost: the queued one, with the given text. */
const held = (id: string, content: string) =>
  create(MemoSchema, {
    name: `memos/${id}`,
    creator: ALICE,
    content,
    createTime: getOutboxItems().find((item) => item.record.id === id)?.memo.createTime,
  });

/** google.rpc.ErrorInfo, as the server attaches it to a refusal. */
const errorInfo = (reason: string, metadata: Record<string, string>) => {
  const writer = new BinaryWriter().tag(1, WireType.LengthDelimited).string(reason);
  for (const [key, value] of Object.entries(metadata)) {
    const entry = new BinaryWriter().tag(1, WireType.LengthDelimited).string(key).tag(2, WireType.LengthDelimited).string(value).finish();
    writer.tag(3, WireType.LengthDelimited).bytes(entry);
  }
  return { type: "google.rpc.ErrorInfo", value: writer.finish() };
};

/** A refusal as it arrives from the server, carrying its ErrorInfo. */
const refusal = (message: string, code: Code, detail: ReturnType<typeof errorInfo>) => {
  const error = new ConnectError(message, code);
  error.details = [detail];
  return error;
};

const contents = () => getOutboxItems().map((item) => item.memo.content);
const sent = () => clients.createMemo.mock.calls.map(([request]) => (request as CreateMemoRequest).memo?.content);

describe("outbox drain", () => {
  let onSent: Mock<OutboxSink>;
  let upload: Mock<OutboxUploader>;
  let stop: () => void;

  beforeEach(async () => {
    localStorage.clear();
    vi.stubGlobal("indexedDB", new IDBFactory());
    closeOfflineDatabaseForTests();
    resetOutboxForTests();
    await loadOutbox();
    setOutboxUser(ALICE);
    reportReachable();
    clients.createMemo.mockReset();
    clients.getMemo.mockReset();
    clients.updateMemo.mockReset();
    clients.deleteMemo.mockReset();
    clients.createMemo.mockImplementation(async (request: CreateMemoRequest) => serverCreates(request));
    onSent = vi.fn<OutboxSink>();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    clients.getAttachment.mockReset();
    upload = vi.fn<OutboxUploader>(async (spec) =>
      create(AttachmentSchema, {
        name: `attachments/${spec.attachmentId}`,
        filename: spec.attachment?.filename,
        type: spec.attachment?.type,
        creator: ALICE,
        size: spec.totalSize,
      }),
    );
    stop = startOutboxDrain({ onSent, upload });
  });

  afterEach(() => {
    stop();
    reportReachable();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sends memos in the order they were written and removes each once confirmed", async () => {
    await queue("first");
    await queue("second");
    await queue("third");

    await drainOutbox();

    expect(sent()).toEqual(["first", "second", "third"]);
    expect(getOutboxItems()).toEqual([]);
    expect(onSent).toHaveBeenCalledTimes(3);
    expect(onSent.mock.calls[0][0].name).toBe(`memos/${(clients.createMemo.mock.calls[0][0] as CreateMemoRequest).memoId}`);
  });

  it("sends a comment after the memo it is on, under the name that memo got", async () => {
    const parent = await queue("parent");
    await enqueueMemo(create(CreateMemoRequestSchema, { memo: create(MemoSchema, { content: "comment", parent: parent.name }) }), ALICE);

    await drainOutbox();

    const requests = clients.createMemo.mock.calls.map(([request]) => request as CreateMemoRequest);
    expect(requests.map((request) => request.memo?.content)).toEqual(["parent", "comment"]);
    expect(requests[1].memo?.parent).toBe(`memos/${requests[0].memoId}`);
    expect(getOutboxItems()).toEqual([]);
  });

  it("holds a comment back while its memo is refused, and sends it once the memo goes through", async () => {
    const parent = await queue("parent");
    await enqueueMemo(create(CreateMemoRequestSchema, { memo: create(MemoSchema, { content: "comment", parent: parent.name }) }), ALICE);
    clients.createMemo.mockRejectedValueOnce(new ConnectError("refused", Code.InvalidArgument));

    await drainOutbox();
    expect(sent()).toEqual(["parent"]);
    expect(contents()).toEqual(["parent", "comment"]);

    await retryOutboxRecord(parent.name.slice("memos/".length));
    await drainOutbox();
    expect(sent()).toEqual(["parent", "parent", "comment"]);
    expect(getOutboxItems()).toEqual([]);
  });

  it("keeps everything while the server does not answer, and sends once it does", async () => {
    await queue("written offline");
    clients.createMemo.mockRejectedValueOnce(noAnswer());

    await drainOutbox();
    expect(contents()).toEqual(["written offline"]);
    expect(getOutboxItems()[0].record.state).toBe("queued");
    // No answer is not an attempt that counts against the memo.
    expect(getOutboxItems()[0].record.attempts).toBe(0);

    // Unreachable: nothing is even tried.
    reportUnreachable();
    await drainOutbox();
    expect(clients.createMemo).toHaveBeenCalledTimes(1);

    reportReachable();
    await drainOutbox();
    expect(getOutboxItems()).toEqual([]);
    expect(clients.createMemo).toHaveBeenCalledTimes(2);
  });

  it("does not take an outbox it could not read for an empty one", async () => {
    await queue("still stored");
    // The database cannot be opened this time, as when another tab blocks it.
    vi.stubGlobal("indexedDB", undefined);
    closeOfflineDatabaseForTests();

    await expect(drainOutbox()).rejects.toThrow("The outbox could not be read");

    expect(clients.createMemo).not.toHaveBeenCalled();
  });

  it("keeps reporting an outbox it cannot read, and sends once it can", async () => {
    await queue("still stored");
    const working = indexedDB;
    vi.stubGlobal("indexedDB", undefined);
    closeOfflineDatabaseForTests();

    // The first failure, and the retry that fails as well.
    await expect(drainOutbox()).rejects.toThrow("The outbox could not be read");
    await expect(drainOutbox()).rejects.toThrow("The outbox could not be read");
    expect(clients.createMemo).not.toHaveBeenCalled();

    // The database can be opened again.
    vi.stubGlobal("indexedDB", working);
    await drainOutbox();

    expect(clients.createMemo).toHaveBeenCalledTimes(1);
    expect(getOutboxItems()).toEqual([]);
  });

  it("tries again by itself when the server answers that it is unavailable", async () => {
    await queue("server restarting");
    // The server's own answer, as it gives while shutting down: it is reachable, so no
    // return of the connection will start the drain again.
    clients.createMemo.mockRejectedValueOnce(new ConnectError("server is shutting down", Code.Unavailable));

    await drainOutbox();
    expect(getOutboxItems()[0].record.state).toBe("queued");
    expect(getOutboxItems()[0].record.attempts).toBe(0);

    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitFor(() => expect(getOutboxItems()).toEqual([]));
    expect(clients.createMemo).toHaveBeenCalledTimes(2);
  });

  it("treats AlreadyExists as sent when the existing memo is this user's own", async () => {
    await queue("reply was lost");
    // The first attempt reached the server; only its reply never arrived.
    clients.createMemo.mockRejectedValueOnce(noAnswer());
    await drainOutbox();
    const id = getOutboxItems()[0].record.id;

    clients.createMemo.mockRejectedValueOnce(new ConnectError(`memo with ID "${id}" already exists`, Code.AlreadyExists));
    clients.getMemo.mockResolvedValueOnce(held(id, "reply was lost"));
    await drainOutbox();

    expect(clients.getMemo).toHaveBeenCalledWith({ name: `memos/${id}` });
    expect(getOutboxItems()).toEqual([]);
    expect(onSent).toHaveBeenCalledTimes(1);
    // The same ID both times: that is what made the retry safe.
    expect(clients.createMemo.mock.calls.map(([request]) => (request as CreateMemoRequest).memoId)).toEqual([id, id]);
  });

  it("accepts a later edit from another device after the create reply is lost", async () => {
    const memo = await queue("original");
    clients.createMemo.mockRejectedValueOnce(noAnswer());
    await drainOutbox();
    const remote = held(memo.name.slice("memos/".length), "edited on my phone");
    clients.createMemo.mockRejectedValueOnce(new ConnectError("exists", Code.AlreadyExists));
    clients.getMemo.mockResolvedValueOnce(remote);
    await drainOutbox();
    expect(clients.updateMemo).not.toHaveBeenCalled();
    expect(onSent.mock.calls[0][0]).toEqual(remote);
  });

  it("replays a local visibility change without reverting remotely edited text", async () => {
    await queue("original");
    clients.createMemo.mockRejectedValueOnce(noAnswer());
    await drainOutbox();
    const id = getOutboxItems()[0].record.id;
    await updateQueuedMemo(id, { visibility: Visibility.PRIVATE }, ["visibility"]);
    const remote = held(id, "edited elsewhere");
    clients.createMemo.mockRejectedValueOnce(new ConnectError("exists", Code.AlreadyExists));
    clients.getMemo.mockResolvedValueOnce(remote);
    clients.updateMemo.mockResolvedValueOnce({ ...remote, visibility: Visibility.PRIVATE });
    await drainOutbox();
    expect(clients.updateMemo.mock.calls[0][0].updateMask.paths).toEqual(["visibility"]);
    expect(onSent.mock.calls[0][0].content).toBe("edited elsewhere");
  });

  it("preserves both copies if a pre-upgrade record has no edit history", async () => {
    await queue("local text");
    const { record } = getOutboxItems()[0];
    const { editedPaths: _, ...legacy } = record;
    await withStore(OUTBOX_STORE, "readwrite", (store) => store.put(legacy));
    clients.createMemo.mockRejectedValueOnce(new ConnectError("exists", Code.AlreadyExists));
    clients.getMemo.mockResolvedValueOnce(held(record.id, "remote text"));
    await drainOutbox();
    expect(clients.updateMemo).not.toHaveBeenCalled();
    expect(getOutboxItems()[0]).toMatchObject({ memo: { content: "local text" }, record: { state: "rejected" } });
  });

  it("leaves a confirmed memo alone when a sibling removed the record before the create returned", async () => {
    await queue("confirmed elsewhere");
    clients.createMemo.mockImplementationOnce(async (request: CreateMemoRequest) => {
      await withStore(OUTBOX_STORE, "readwrite", (store) => store.delete(request.memoId));
      await refreshOutbox();
      return serverCreates(request);
    });
    await drainOutbox();
    expect(clients.deleteMemo).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();
  });

  it("confirms the stored record after a transient read failure during create", async () => {
    await queue("still stored");
    clients.createMemo.mockImplementationOnce(async (request: CreateMemoRequest) => {
      vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementationOnce(() => {
        throw new Error("temporarily unreadable");
      });
      expect(await refreshOutbox()).toBe(false);
      return serverCreates(request);
    });
    await drainOutbox();
    expect(clients.deleteMemo).not.toHaveBeenCalled();
    expect(onSent).toHaveBeenCalledOnce();
  });

  it("undoes an explicitly discarded create after a lost reply and reload", async () => {
    const memo = await queue("discard later");
    clients.createMemo.mockRejectedValueOnce(noAnswer());
    await drainOutbox();
    const id = getOutboxItems()[0].record.id;
    await discardOutboxRecord(id);
    expect(contents()).toEqual([]);
    resetOutboxForTests();
    await loadOutbox();
    setOutboxUser(ALICE);
    clients.getMemo.mockResolvedValueOnce({ ...memo, creator: ALICE });
    await drainOutbox();
    expect(clients.deleteMemo).toHaveBeenCalledWith({ name: memo.name });
    expect(onSent).not.toHaveBeenCalled();
  });

  describe("a memo that changes while the server already has an older copy", () => {
    /** The server answering an update with the memo as asked for. */
    const serverUpdates = () =>
      clients.updateMemo.mockImplementation(async ({ memo }: { memo: Memo }) => ({ ...memo, creator: ALICE }) as Memo);

    it("brings the server's copy up to date when the memo was edited after a lost reply", async () => {
      await queue("first text");
      const id = getOutboxItems()[0].record.id;
      // The create reached the server and its reply was lost; the user then edits the memo.
      clients.createMemo.mockRejectedValueOnce(noAnswer());
      await drainOutbox();
      await updateQueuedMemo(id, { content: "edited while it waited" }, ["content"]);

      clients.createMemo.mockRejectedValueOnce(new ConnectError("already exists", Code.AlreadyExists));
      clients.getMemo.mockResolvedValueOnce(held(id, "first text"));
      serverUpdates();
      await drainOutbox();

      // The older copy is not taken as the memo: the edit is sent as an update.
      expect(clients.updateMemo).toHaveBeenCalledTimes(1);
      const [{ memo, updateMask }] = clients.updateMemo.mock.calls[0] as [{ memo: Memo; updateMask: { paths: string[] } }];
      expect(memo.name).toBe(`memos/${id}`);
      expect(memo.content).toBe("edited while it waited");
      expect(updateMask.paths).toEqual(["content"]);
      expect((onSent.mock.calls[0][0] as Memo).content).toBe("edited while it waited");
      expect(getOutboxItems()).toEqual([]);
    });

    it("keeps an edit made while the create was in flight", async () => {
      await queue("sent as written");
      const id = getOutboxItems()[0].record.id;
      let answer: (memo: Memo) => void = () => undefined;
      clients.createMemo.mockImplementationOnce(
        (request: CreateMemoRequest) =>
          new Promise<Memo>((resolve) => {
            answer = () => resolve(serverCreates(request));
          }),
      );
      const draining = drainOutbox();
      await vi.waitFor(() => expect(clients.createMemo).toHaveBeenCalledTimes(1));
      // The request is out; the user edits the memo before the server answers.
      await updateQueuedMemo(id, { content: "edited in the meantime" }, ["content"]);
      clients.createMemo.mockRejectedValueOnce(new ConnectError("already exists", Code.AlreadyExists));
      clients.getMemo.mockResolvedValueOnce(held(id, "sent as written"));
      serverUpdates();
      answer(create(MemoSchema));
      await draining;

      // The answer to the older request did not settle it. The edit went out as an update.
      expect(clients.updateMemo).toHaveBeenCalledTimes(1);
      expect(onSent).toHaveBeenCalledTimes(1);
      expect((onSent.mock.calls[0][0] as Memo).content).toBe("edited in the meantime");
      expect(getOutboxItems()).toEqual([]);
    });

    it("keeps an edit made while the update that brings the server's copy up to date was in flight", async () => {
      await queue("first text");
      const id = getOutboxItems()[0].record.id;
      const onServer = () => held(id, "first text");
      clients.createMemo.mockRejectedValueOnce(noAnswer());
      await drainOutbox();
      clients.createMemo.mockRejectedValue(new ConnectError("already exists", Code.AlreadyExists));
      clients.getMemo.mockResolvedValueOnce(onServer());
      await updateQueuedMemo(id, { content: "second text" }, ["content"]);
      let answer: () => void = () => undefined;
      clients.updateMemo.mockImplementationOnce(
        ({ memo }: { memo: Memo }) =>
          new Promise<Memo>((resolve) => {
            answer = () => resolve({ ...memo, creator: ALICE } as Memo);
          }),
      );
      const draining = drainOutbox();
      await vi.waitFor(() => expect(clients.updateMemo).toHaveBeenCalledTimes(1));
      // The second text is on its way; the user edits once more before the server answers.
      await updateQueuedMemo(id, { content: "third text" }, ["content"]);
      clients.getMemo.mockResolvedValueOnce(held(id, "second text"));
      serverUpdates();
      answer();
      await draining;

      expect(clients.updateMemo).toHaveBeenCalledTimes(2);
      expect(onSent).toHaveBeenCalledTimes(1);
      expect((onSent.mock.calls[0][0] as Memo).content).toBe("third text");
      expect(getOutboxItems()).toEqual([]);
    });

    it("sends a changed writing time to the server's copy", async () => {
      await queue("written on another day");
      const id = getOutboxItems()[0].record.id;
      const onServer = held(id, "written on another day");
      clients.createMemo.mockRejectedValueOnce(noAnswer());
      await drainOutbox();
      // The time was changed after the create whose reply was lost.
      const moved = { ...onServer.createTime!, seconds: onServer.createTime!.seconds - 86_400n };
      await updateQueuedMemo(id, { createTime: moved }, ["create_time"]);
      clients.createMemo.mockRejectedValueOnce(new ConnectError("already exists", Code.AlreadyExists));
      clients.getMemo.mockResolvedValueOnce(onServer);
      serverUpdates();
      await drainOutbox();

      const [{ memo, updateMask }] = clients.updateMemo.mock.calls[0] as [{ memo: Memo; updateMask: { paths: string[] } }];
      expect(updateMask.paths).toEqual(["create_time"]);
      expect(memo.createTime?.seconds).toBe(moved.seconds);
      expect(getOutboxItems()).toEqual([]);
    });

    it("replays outgoing references and a custom update time after a lost reply", async () => {
      const original = await queue("linked");
      const id = getOutboxItems()[0].record.id;
      clients.createMemo.mockRejectedValueOnce(noAnswer());
      await drainOutbox();
      const { relations } = create(MemoSchema, {
        relations: [{ type: MemoRelation_Type.REFERENCE, relatedMemo: { name: "memos/target" } }],
      });
      const updateTime = { ...original.updateTime!, seconds: original.updateTime!.seconds - 60n };
      await updateQueuedMemo(id, { relations, updateTime }, ["relations", "update_time"]);
      clients.createMemo.mockRejectedValueOnce(new ConnectError("exists", Code.AlreadyExists));
      clients.getMemo.mockResolvedValueOnce(original);
      serverUpdates();
      await drainOutbox();

      expect(clients.updateMemo).toHaveBeenCalledWith(
        expect.objectContaining({
          memo: expect.objectContaining({ name: original.name, relations, updateTime }),
          updateMask: expect.objectContaining({ paths: ["relations", "update_time"] }),
        }),
      );
      expect(getOutboxItems()).toEqual([]);
    });

    it("removes outgoing references once, preserving backlinks and the time of the accepted edit", async () => {
      const original = await enqueueMemo(
        create(CreateMemoRequestSchema, {
          memo: { content: "linked", relations: [{ type: MemoRelation_Type.REFERENCE, relatedMemo: { name: "memos/target" } }] },
        }),
        ALICE,
      );
      const id = getOutboxItems()[0].record.id;
      clients.createMemo.mockRejectedValueOnce(noAnswer());
      await drainOutbox();
      await updateQueuedMemo(id, { relations: [] }, ["relations", "update_time"]);
      clients.createMemo.mockRejectedValue(new ConnectError("exists", Code.AlreadyExists));
      clients.getMemo.mockResolvedValueOnce(original);
      clients.updateMemo.mockRejectedValueOnce(noAnswer());
      await drainOutbox();
      expect(clients.updateMemo.mock.calls[0][0].updateMask.paths).toEqual(["relations", "update_time"]);
      expect(clients.updateMemo.mock.calls[0][0].memo.relations).toEqual([]);

      const applied = create(MemoSchema, {
        name: original.name,
        creator: ALICE,
        content: original.content,
        updateTime: { seconds: original.updateTime!.seconds + 60n },
        relations: [{ type: MemoRelation_Type.REFERENCE, memo: { name: "memos/other" }, relatedMemo: { name: original.name } }],
      });
      clients.getMemo.mockResolvedValueOnce(applied);
      await drainOutbox();
      expect(clients.updateMemo).toHaveBeenCalledOnce();
      expect(onSent).toHaveBeenCalledWith(applied);
      expect(getOutboxItems()).toEqual([]);
    });

    it("discards a rejected edit without deleting the committed memo", async () => {
      const original = await queue("committed");
      const id = getOutboxItems()[0].record.id;
      clients.createMemo.mockRejectedValueOnce(noAnswer());
      await drainOutbox();
      await updateQueuedMemo(id, { content: "refused edit" }, ["content"]);
      clients.createMemo.mockRejectedValueOnce(new ConnectError("exists", Code.AlreadyExists));
      clients.getMemo.mockResolvedValue(original);
      clients.updateMemo.mockRejectedValueOnce(new ConnectError("too long", Code.ResourceExhausted));
      await drainOutbox();
      expect(getOutboxItems()[0].record.state).toBe("rejected");

      await discardOutboxRecord(id);
      await drainOutbox();
      expect(clients.deleteMemo).not.toHaveBeenCalled();
      expect(getOutboxItems()).toEqual([]);
    });

    it("does not set aside a memo that was fixed while its refused request was in flight", async () => {
      await queue("not acceptable");
      const id = getOutboxItems()[0].record.id;
      let refuse: () => void = () => undefined;
      clients.createMemo.mockImplementationOnce(
        () =>
          new Promise<Memo>((_resolve, reject) => {
            refuse = () => reject(new ConnectError("content is not acceptable", Code.InvalidArgument));
          }),
      );
      const draining = drainOutbox();
      await vi.waitFor(() => expect(clients.createMemo).toHaveBeenCalledTimes(1));
      await updateQueuedMemo(id, { content: "acceptable now" }, ["content"]);
      refuse();
      await draining;

      // The refusal was of the old text. The memo as it is now went out and was accepted.
      expect(clients.createMemo).toHaveBeenCalledTimes(2);
      expect((onSent.mock.calls[0][0] as Memo).content).toBe("acceptable now");
      expect(getOutboxItems()).toEqual([]);
    });

    it("keeps an edit made while the caches were being brought up to date", async () => {
      await queue("first text");
      const id = getOutboxItems()[0].record.id;
      // The app's part of a confirmation takes a moment: it refetches the lists.
      let finish: () => void = () => undefined;
      onSent.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
      const draining = drainOutbox();
      await vi.waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
      await updateQueuedMemo(id, { content: "edited just then" }, ["content"]);
      clients.createMemo.mockRejectedValueOnce(new ConnectError("already exists", Code.AlreadyExists));
      clients.getMemo.mockResolvedValueOnce(held(id, "first text"));
      serverUpdates();
      finish();
      await draining;

      // The record was not removed with the older text's confirmation; the edit went out.
      expect(clients.updateMemo).toHaveBeenCalledTimes(1);
      expect((onSent.mock.calls[1][0] as Memo).content).toBe("edited just then");
      expect(getOutboxItems()).toEqual([]);
    });

    it("leaves the server's copy alone when another tab sent the memo meanwhile", async () => {
      await queue("first text");
      const id = getOutboxItems()[0].record.id;
      clients.createMemo.mockRejectedValueOnce(new ConnectError("already exists", Code.AlreadyExists));
      let answer: (memo: Memo) => void = () => undefined;
      clients.getMemo.mockImplementationOnce(() => new Promise<Memo>((resolve) => (answer = resolve)));
      const draining = drainOutbox();
      await vi.waitFor(() => expect(clients.getMemo).toHaveBeenCalledTimes(1));
      // Another tab confirmed the memo and removed its record; this tab has not heard yet.
      // Since then the memo was edited on the server.
      await withStore(OUTBOX_STORE, "readwrite", (store) => store.delete(id));
      answer(held(id, "edited on the server since"));
      await draining;

      // The older text this tab still held is not written over that edit.
      expect(clients.updateMemo).not.toHaveBeenCalled();
      expect(onSent).not.toHaveBeenCalled();
      expect(getOutboxItems()).toEqual([]);
    });

    it("deletes a memo that was discarded while its create was in flight", async () => {
      await queue("changed my mind");
      const id = getOutboxItems()[0].record.id;
      let answer: () => void = () => undefined;
      clients.createMemo.mockImplementationOnce(
        (request: CreateMemoRequest) =>
          new Promise<Memo>((resolve) => {
            answer = () => resolve(serverCreates(request));
          }),
      );
      clients.deleteMemo.mockResolvedValue({});
      const draining = drainOutbox();
      await vi.waitFor(() => expect(clients.createMemo).toHaveBeenCalledTimes(1));
      await discardOutboxRecord(id);
      answer();
      await draining;

      // The server made it all the same, so it is removed there; it never shows as a memo.
      expect(clients.deleteMemo).toHaveBeenCalledWith({ name: `memos/${id}` });
      expect(onSent).not.toHaveBeenCalled();
      expect(getOutboxItems()).toEqual([]);
    });

    it("shows a discarded memo the server made when it cannot be deleted there", async () => {
      await queue("could not be undone");
      const id = getOutboxItems()[0].record.id;
      let answer: () => void = () => undefined;
      clients.createMemo.mockImplementationOnce(
        (request: CreateMemoRequest) =>
          new Promise<Memo>((resolve) => {
            answer = () => resolve(serverCreates(request));
          }),
      );
      clients.deleteMemo.mockRejectedValue(new ConnectError("cannot delete", Code.PermissionDenied));
      const draining = drainOutbox();
      await vi.waitFor(() => expect(clients.createMemo).toHaveBeenCalledTimes(1));
      await discardOutboxRecord(id);
      answer();
      await draining;

      // It exists, so the user is shown it and can delete it by hand.
      expect(onSent).toHaveBeenCalledTimes(1);
    });
  });

  it("takes a new ID when the existing memo belongs to someone else", async () => {
    await queue("collided");
    const oldId = getOutboxItems()[0].record.id;
    clients.createMemo.mockRejectedValueOnce(new ConnectError("already exists", Code.AlreadyExists));
    clients.getMemo.mockRejectedValueOnce(new ConnectError("not found", Code.NotFound));

    await drainOutbox();

    expect(getOutboxItems()).toEqual([]);
    const ids = clients.createMemo.mock.calls.map(([request]) => (request as CreateMemoRequest).memoId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(oldId);
    expect(ids[1]).not.toBe(oldId);
    expect(sent()).toEqual(["collided", "collided"]);
  });

  it("sets a refused memo aside with the reason and still sends the ones behind it", async () => {
    await queue("too long");
    await queue("fine");
    clients.createMemo.mockRejectedValueOnce(new ConnectError("content is too long", Code.InvalidArgument));

    await drainOutbox();

    expect(contents()).toEqual(["too long"]);
    const [refused] = getOutboxItems();
    expect(refused.record.state).toBe("rejected");
    expect(refused.record.lastError).toEqual({ code: Code.InvalidArgument, message: "content is too long" });
    expect(sent()).toEqual(["too long", "fine"]);

    // A refused memo is not tried again by itself.
    await drainOutbox();
    expect(clients.createMemo).toHaveBeenCalledTimes(2);
  });

  it("waits out a rate limit without giving up on the memo", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    await queue("rate limited");
    const rateLimited = refusal("too many requests", Code.ResourceExhausted, errorInfo("RATE_LIMITED", { retry_after_seconds: "7" }));
    clients.createMemo.mockRejectedValueOnce(rateLimited);

    await drainOutbox();
    expect(getOutboxItems()[0].record.state).toBe("queued");
    expect(getOutboxItems()[0].record.attempts).toBe(0);

    await queue("also waiting");
    requestOutboxDrain();
    await drainOutbox();
    expect(sent()).toEqual(["rate limited"]);
    // It comes back by itself after the stated delay.
    await vi.advanceTimersByTimeAsync(6_999);
    expect(clients.createMemo).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(getOutboxItems()).toEqual([]));
    expect(sent()).toEqual(["rate limited", "rate limited", "also waiting"]);
  });

  it("keeps the memo when the session has ended", async () => {
    await queue("needs sign-in");
    clients.createMemo.mockRejectedValueOnce(new ConnectError("session expired", Code.Unauthenticated));

    await drainOutbox();

    expect(getOutboxItems()[0].record.state).toBe("queued");
    expect(contents()).toEqual(["needs sign-in"]);
  });

  it("retries an unclear failure a limited number of times, then sets the memo aside", async () => {
    await queue("server keeps failing");
    clients.createMemo.mockRejectedValue(new ConnectError("internal error", Code.Internal));

    for (let attempt = 1; attempt < MAX_UNCLEAR_ATTEMPTS; attempt++) {
      await drainOutbox();
      expect(getOutboxItems()[0].record.state).toBe("queued");
      expect(getOutboxItems()[0].record.attempts).toBe(attempt);
    }
    await drainOutbox();

    expect(getOutboxItems()[0].record.state).toBe("rejected");
    expect(clients.createMemo).toHaveBeenCalledTimes(MAX_UNCLEAR_ATTEMPTS);
  });

  it("starts sending as soon as the server becomes reachable", async () => {
    reportUnreachable();
    await queue("waiting for the server");
    await drainOutbox();
    expect(clients.createMemo).not.toHaveBeenCalled();

    reportReachable();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(getOutboxItems()).toEqual([]));
    expect(sent()).toEqual(["waiting for the server"]);
  });

  describe("a memo with files", () => {
    const FILE_ID = "file0000000000000000aa";
    const TEXT = "the bytes of the file";

    const queueWithFile = (content: string) => {
      const blob = new Blob([TEXT], { type: "text/plain" });
      const attachment = create(AttachmentSchema, { filename: "notes.txt", type: "text/plain" });
      const spec = create(UploadAttachmentSpecSchema, { attachment, attachmentId: FILE_ID, totalSize: BigInt(blob.size) });
      const listed = create(AttachmentSchema, { name: `attachments/${FILE_ID}`, filename: "notes.txt", type: "text/plain" });
      const request = create(CreateMemoRequestSchema, { memo: create(MemoSchema, { content, attachments: [listed] }) });
      return enqueueMemo(request, ALICE, [{ id: FILE_ID, spec, blob }]);
    };
    const fileState = () => getOutboxItems()[0]?.record.files?.[0].state;
    const onServer = () => create(AttachmentSchema, { name: `attachments/${FILE_ID}`, creator: ALICE, size: BigInt(TEXT.length) });

    it("shows its files before they are uploaded, under the names they will have", async () => {
      const memo = await queueWithFile("with a file");

      expect(memo.attachments.map((attachment) => attachment.name)).toEqual([`attachments/${FILE_ID}`]);
      expect(memo.attachments[0].filename).toBe("notes.txt");
      expect(fileState()).toBe("stored");
      expect((await readOutboxFile(FILE_ID))?.size).toBe(TEXT.length);
    });

    it("uploads the files first, then creates the memo with its attachments by name", async () => {
      await queueWithFile("with a file");

      await drainOutbox();

      expect(upload).toHaveBeenCalledTimes(1);
      const [spec, bytes] = upload.mock.calls[0];
      expect(spec.attachmentId).toBe(FILE_ID);
      expect(spec.attachment?.filename).toBe("notes.txt");
      expect(bytes.size).toBe(TEXT.length);
      const request = clients.createMemo.mock.calls[0][0] as CreateMemoRequest;
      // Names only: the server links attachments by name and needs nothing else.
      expect(request.memo?.attachments.map((attachment) => [attachment.name, attachment.filename])).toEqual([
        [`attachments/${FILE_ID}`, ""],
      ]);
      expect(upload.mock.invocationCallOrder[0]).toBeLessThan(clients.createMemo.mock.invocationCallOrder[0]);
      expect(getOutboxItems()).toEqual([]);
      // The bytes go with the record.
      expect(await readOutboxFile(FILE_ID)).toBeUndefined();
    });

    it("stops showing the local copy before the created memo is drawn, and lets the bytes go later", async () => {
      const original = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };
      const revokeObjectURL = vi.fn();
      Object.assign(URL, { createObjectURL: () => "blob:local-copy", revokeObjectURL });
      try {
        const name = `attachments/${FILE_ID}`;
        await queueWithFile("with a picture");
        expect(getPendingFileUrl(name)).toBe("blob:local-copy");

        let urlWhenDrawn: string | undefined = "not drawn";
        onSent.mockImplementation(() => {
          urlWhenDrawn = getPendingFileUrl(name);
        });
        await drainOutbox();

        // A view that draws the created memo builds the server's URL, not the local one.
        expect(urlWhenDrawn).toBeUndefined();
        // A view that still holds the local URL keeps a working image for a while.
        expect(revokeObjectURL).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(revokeObjectURL).toHaveBeenCalledWith("blob:local-copy");
      } finally {
        Object.assign(URL, original);
      }
    });

    it("does not upload a file again once the server has it", async () => {
      await queueWithFile("create fails after the upload");
      clients.createMemo.mockRejectedValueOnce(noAnswer());

      await drainOutbox();
      expect(fileState()).toBe("uploaded");

      await drainOutbox();
      expect(upload).toHaveBeenCalledTimes(1);
      expect(getOutboxItems()).toEqual([]);
    });

    it("does not create a memo another tab sent while its file was uploading", async () => {
      await queueWithFile("with a file");
      const id = getOutboxItems()[0].record.id;
      let finishUpload: () => void = () => undefined;
      upload.mockImplementationOnce(
        (spec) =>
          new Promise((resolve) => {
            finishUpload = () => resolve(create(AttachmentSchema, { name: `attachments/${spec.attachmentId}`, creator: ALICE }));
          }),
      );
      const draining = drainOutbox();
      await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
      // Another tab, with no lock to hold it back, sent the memo and removed its record.
      await withStore(OUTBOX_STORE, "readwrite", (store) => store.delete(id));
      finishUpload();
      await draining;

      expect(clients.createMemo).not.toHaveBeenCalled();
      expect(getOutboxItems()).toEqual([]);
    });

    it("uploads nothing more once the drain has been stopped", async () => {
      await queueWithFile("with a file");
      const id = getOutboxItems()[0].record.id;
      await markOutboxFile(id, FILE_ID, "started");
      let answer: () => void = () => undefined;
      clients.getAttachment.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            answer = () => reject(new ConnectError("not found", Code.NotFound));
          }),
      );
      const draining = drainOutbox();
      await vi.waitFor(() => expect(clients.getAttachment).toHaveBeenCalledTimes(1));
      // The user signs out while the server is being asked about the file.
      stop();
      answer();
      await draining;

      // The loop that was still running does not send the file with the next session.
      expect(upload).not.toHaveBeenCalled();
      expect(clients.createMemo).not.toHaveBeenCalled();
    });

    it("takes a photo the server made smaller as the file it already has", async () => {
      await queueWithFile("a photo");
      const id = getOutboxItems()[0].record.id;
      await markOutboxFile(id, FILE_ID, "started");
      // The server strips a photo's metadata, so its copy is not the size that was sent.
      clients.getAttachment.mockResolvedValueOnce({ ...onServer(), size: BigInt(TEXT.length - 5) });

      await drainOutbox();

      expect(upload).not.toHaveBeenCalled();
      expect(getOutboxItems()).toEqual([]);
    });

    it("asks the server before repeating an upload that may have finished", async () => {
      await queueWithFile("upload reply was lost");
      upload.mockRejectedValueOnce(noAnswer());

      await drainOutbox();
      expect(fileState()).toBe("started");
      expect(clients.createMemo).not.toHaveBeenCalled();

      // The upload did get through: the server has the file, this user's, the same size.
      clients.getAttachment.mockResolvedValueOnce(onServer());
      await drainOutbox();

      expect(clients.getAttachment).toHaveBeenCalledWith({ name: `attachments/${FILE_ID}` });
      expect(upload).toHaveBeenCalledTimes(1);
      expect(getOutboxItems()).toEqual([]);
    });

    it("uploads again when the server does not have the file", async () => {
      await queueWithFile("upload never arrived");
      upload.mockRejectedValueOnce(noAnswer());
      await drainOutbox();

      clients.getAttachment.mockRejectedValueOnce(new ConnectError("not found", Code.NotFound));
      await drainOutbox();

      expect(upload).toHaveBeenCalledTimes(2);
      expect(getOutboxItems()).toEqual([]);
    });

    it("sets the memo aside when the server refuses a file, and never creates it without the file", async () => {
      await queueWithFile("file over the limit");
      upload.mockRejectedValueOnce(
        refusal("quota exceeded", Code.ResourceExhausted, errorInfo("QUOTA_EXCEEDED", { metric: "UPLOAD_BYTES", limit: "10" })),
      );

      await drainOutbox();

      expect(getOutboxItems()[0].record.state).toBe("rejected");
      expect(clients.createMemo).not.toHaveBeenCalled();
      // The bytes stay with the refused memo, so it can be retried or edited.
      expect((await readOutboxFile(FILE_ID))?.size).toBe(TEXT.length);
    });

    it("keeps the file when the server gives no answer during the upload", async () => {
      await queueWithFile("offline");
      upload.mockRejectedValue(noAnswer());

      await drainOutbox();

      expect(getOutboxItems()[0].record.state).toBe("queued");
      expect(getOutboxItems()[0].record.attempts).toBe(0);
      expect((await readOutboxFile(FILE_ID))?.size).toBe(TEXT.length);
    });
  });

  describe("what a set-aside memo shows", () => {
    it("offers another try only when the server never gave a clear answer", () => {
      // A refusal is about the content: sending it again unchanged is refused again.
      expect(canRetryUnchanged({ code: Code.InvalidArgument })).toBe(false);
      expect(canRetryUnchanged({ code: Code.PermissionDenied })).toBe(false);
      expect(canRetryUnchanged({ code: Code.ResourceExhausted })).toBe(false);
      // Failures that were never understood may pass next time.
      expect(canRetryUnchanged({ code: Code.Internal })).toBe(true);
      expect(canRetryUnchanged({ code: Code.Unknown })).toBe(true);
      expect(canRetryUnchanged(undefined)).toBe(false);
    });

    it("reads the server's reason as a sentence", () => {
      const withReason = (message: string) => ({ record: { lastError: { message } } });
      expect(syncFailureSentence(withReason("content is too long (max 8192 characters)"), "fallback")).toBe(
        "Content is too long (max 8192 characters).",
      );
      expect(syncFailureSentence(withReason("Already a sentence."), "fallback")).toBe("Already a sentence.");
      expect(syncFailureSentence({ record: {} }, "Your server didn't accept this memo.")).toBe("Your server didn't accept this memo.");
    });
  });

  describe("classifyFailure", () => {
    it("reads each kind of reply", () => {
      expect(classifyFailure(noAnswer()).kind).toBe("unreachable");
      expect(classifyFailure(new ConnectError("bad gateway", Code.Unavailable)).kind).toBe("unreachable");
      expect(classifyFailure(new ConnectError("expired", Code.Unauthenticated)).kind).toBe("unauthenticated");
      expect(classifyFailure(new ConnectError("bad", Code.InvalidArgument)).kind).toBe("rejected");
      expect(classifyFailure(new ConnectError("denied", Code.PermissionDenied)).kind).toBe("rejected");
      expect(classifyFailure(new ConnectError("state", Code.FailedPrecondition)).kind).toBe("rejected");
      expect(classifyFailure(new ConnectError("gone", Code.NotFound)).kind).toBe("rejected");
      expect(classifyFailure(new ConnectError("boom", Code.Internal)).kind).toBe("unclear");
      expect(classifyFailure(new Error("boom")).kind).toBe("unclear");
    });

    it("tells a usage limit from a rate limit", () => {
      // A usage limit carries no delay: waiting does not help, so the memo is refused.
      const quota = refusal(
        "quota exceeded",
        Code.ResourceExhausted,
        errorInfo("QUOTA_EXCEEDED", { metric: "MEMO_COUNT", limit: "100", usage: "100" }),
      );
      expect(classifyFailure(quota)).toEqual({ kind: "rejected" });

      const rateLimited = refusal("too many requests", Code.ResourceExhausted, errorInfo("RATE_LIMITED", { retry_after_seconds: "30" }));
      expect(classifyFailure(rateLimited)).toEqual({ kind: "wait", delayMs: 30_000 });
    });
  });
});
