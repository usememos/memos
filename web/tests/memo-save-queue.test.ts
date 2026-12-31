import { create } from "@bufbuild/protobuf";
import { beforeEach, describe, expect, it, vi } from "vitest";

const clients = vi.hoisted(() => ({ uploadAttachment: vi.fn() }));

vi.mock("@/connect", () => ({ attachmentServiceClient: clients, memoServiceClient: {} }));

import { type MemoSaveOperations, memoService } from "@/components/MemoEditor/edit/services/memoService";
import { createInitialState, type EditorState } from "@/components/MemoEditor/edit/state";
import type { LocalFile } from "@/components/MemoEditor/edit/types/attachment";
import type { QueuedFile } from "@/lib/offline/outbox";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";
import { type Memo, MemoSchema } from "@/types/proto/api/memo_service_pb";

const localFile = (name: string, text: string): LocalFile => ({
  file: new File([text], name, { type: "text/plain" }),
  previewUrl: `blob:${name}`,
});

const stateWith = (overrides: Partial<EditorState>): EditorState => ({ ...createInitialState(), content: "A memo", ...overrides });

describe("saving a new memo that will wait in the outbox", () => {
  let createMemo: ReturnType<typeof vi.fn<MemoSaveOperations["createMemo"]>>;
  let operations: MemoSaveOperations;

  beforeEach(() => {
    clients.uploadAttachment.mockReset();
    createMemo = vi.fn<MemoSaveOperations["createMemo"]>(async (memo) => create(MemoSchema, { ...memo, name: "memos/queued" }) as Memo);
    operations = {
      getMemo: vi.fn(),
      updateMemo: vi.fn(),
      createMemo,
      canQueueMemo: () => true,
    };
  });

  it("hands its new files over instead of uploading them first", async () => {
    const state = stateWith({ localFiles: [localFile("notes.txt", "hello"), localFile("list.txt", "one two")] });

    await memoService.save(state, {}, operations);

    // Nothing touched the network: the memo can be saved with the server unreachable.
    expect(clients.uploadAttachment).not.toHaveBeenCalled();
    const [memo, parent, files] = createMemo.mock.calls[0] as [Memo, string | undefined, QueuedFile[]];
    expect(parent).toBeUndefined();
    expect(files.map((file) => file.spec.attachment?.filename)).toEqual(["notes.txt", "list.txt"]);
    // Each file is named ahead of its upload, and the spec carries that ID to the server.
    for (const file of files) {
      expect(file.id).toMatch(/^[a-zA-Z0-9]{22}$/);
      expect(file.spec.attachmentId).toBe(file.id);
      expect(file.spec.totalSize).toBe(BigInt(file.blob.size));
    }
    // The memo lists them under those names, with what a card needs to show them.
    expect(memo.attachments.map((attachment) => attachment.name)).toEqual(files.map((file) => `attachments/${file.id}`));
    expect(memo.attachments.map((attachment) => [attachment.filename, attachment.type, attachment.size])).toEqual([
      ["notes.txt", "text/plain", 5n],
      ["list.txt", "text/plain", 7n],
    ]);
  });

  it("uploads an image the text already refers to under the ID the text uses", async () => {
    const placed: LocalFile = { ...localFile("photo.png", "bytes"), attachmentId: "PlacedInTextWhileOffline" };
    const state = stateWith({ content: "![photo](/file/attachments/PlacedInTextWhileOffline)", localFiles: [placed] });

    await memoService.save(state, {}, operations);

    const [memo, , files] = createMemo.mock.calls[0] as [Memo, string | undefined, QueuedFile[]];
    expect(files.map((file) => [file.id, file.spec.attachmentId])).toEqual([["PlacedInTextWhileOffline", "PlacedInTextWhileOffline"]]);
    expect(memo.attachments.map((attachment) => attachment.name)).toEqual(["attachments/PlacedInTextWhileOffline"]);
  });

  it("keeps attachments that were already uploaded, with their details, beside the new ones", async () => {
    const saved = create(AttachmentSchema, { name: "attachments/saved", filename: "photo.png", type: "image/png", size: 10n });
    const state = stateWith({
      localFiles: [localFile("notes.txt", "hello")],
      metadata: { ...createInitialState().metadata, attachments: [saved] },
    });

    await memoService.save(state, {}, operations);

    const [memo, , files] = createMemo.mock.calls[0] as [Memo, string | undefined, QueuedFile[]];
    expect(memo.attachments.map((attachment) => attachment.filename)).toEqual(["photo.png", "notes.txt"]);
    expect(files).toHaveLength(1);
  });

  it("hands a comment's files over too", async () => {
    const state = stateWith({ localFiles: [localFile("notes.txt", "hello")] });

    await memoService.save(state, { parentMemoName: "memos/parent" }, operations);

    expect(clients.uploadAttachment).not.toHaveBeenCalled();
    const [, parent, files] = createMemo.mock.calls[0] as [Memo, string | undefined, QueuedFile[]];
    expect(parent).toBe("memos/parent");
    expect(files).toHaveLength(1);
  });

  it("rewrites a memo that is still in the outbox instead of calling the server", async () => {
    const queued = create(MemoSchema, { name: "memos/queued", content: "first draft" });
    const updateQueuedMemo = vi.fn<NonNullable<MemoSaveOperations["updateQueuedMemo"]>>(
      async (update) => ({ ...queued, ...update }) as Memo,
    );
    const queuedOperations: MemoSaveOperations = {
      ...operations,
      getMemo: vi.fn(async () => queued),
      isQueuedMemo: (name) => name === "memos/queued",
      updateQueuedMemo,
    };
    const state = stateWith({ content: "second draft", localFiles: [localFile("notes.txt", "hello")] });

    const result = await memoService.save(state, { memoName: "memos/queued" }, queuedOperations);

    expect(result).toMatchObject({ memoName: "memos/queued", hasChanges: true });
    expect(queuedOperations.updateMemo).not.toHaveBeenCalled();
    expect(clients.uploadAttachment).not.toHaveBeenCalled();
    const [update, mask, files] = updateQueuedMemo.mock.calls[0];
    expect(update.content).toBe("second draft");
    expect(mask).toEqual(expect.arrayContaining(["content", "attachments"]));
    expect(files).toHaveLength(1);
    // The attachment keeps its details, which the card shows until the server has the memo.
    expect(update.attachments?.map((attachment) => attachment.filename)).toEqual(["notes.txt"]);
  });

  it("gives an editor that stays open what it needs to save a queued memo again", async () => {
    let queued = create(MemoSchema, { name: "memos/queued", content: "Milk" });
    const updateQueuedMemo = vi.fn<NonNullable<MemoSaveOperations["updateQueuedMemo"]>>(
      async (update) => (queued = { ...queued, ...update } as Memo),
    );
    const queuedOperations: MemoSaveOperations = {
      ...operations,
      getMemo: async () => queued,
      isQueuedMemo: () => true,
      updateQueuedMemo,
    };
    const file = localFile("notes.txt", "hello");
    const onFileUploaded = vi.fn();
    const first = await memoService.save(
      stateWith({ content: "Bread Milk", localFiles: [file] }),
      { memoName: queued.name, baseMemo: queued, onFileUploaded },
      queuedOperations,
    );

    // The file is the queued memo's now, so the draft lists it and does not add it again.
    expect(onFileUploaded).toHaveBeenCalledExactlyOnceWith(file, queued.attachments[0]);

    // The old text is put back; nothing else changed.
    const state = stateWith({ content: "Milk" });
    const second = await memoService.save(
      { ...state, metadata: { ...state.metadata, attachments: queued.attachments } },
      { memoName: queued.name, baseMemo: first.base ?? create(MemoSchema, { name: "memos/queued", content: "Milk" }) },
      queuedOperations,
    );
    expect(second.hasChanges).toBe(true);
    expect(updateQueuedMemo.mock.lastCall?.[1]).toEqual(["content", "update_time"]);
    expect(queued.content).toBe("Milk");
  });

  it("still edits a saved memo through the server", async () => {
    const saved = create(MemoSchema, { name: "memos/saved", content: "saved" });
    const updateQueuedMemo = vi.fn();
    const savedOperations: MemoSaveOperations = {
      ...operations,
      getMemo: vi.fn(async () => saved),
      updateMemo: vi.fn(async (update) => ({ ...saved, ...update }) as Memo),
      isQueuedMemo: () => false,
      updateQueuedMemo,
    };

    await memoService.save(stateWith({ content: "edited" }), { memoName: "memos/saved" }, savedOperations);

    expect(savedOperations.updateMemo).toHaveBeenCalledTimes(1);
    expect(updateQueuedMemo).not.toHaveBeenCalled();
  });

  it("still uploads first when the browser cannot keep an outbox", async () => {
    clients.uploadAttachment.mockRejectedValue(new Error("upload attempted"));
    const state = stateWith({ localFiles: [localFile("notes.txt", "hello")] });

    await expect(memoService.save(state, {}, { ...operations, canQueueMemo: () => false })).rejects.toThrow("upload attempted");
    expect(createMemo).not.toHaveBeenCalled();
  });
});
