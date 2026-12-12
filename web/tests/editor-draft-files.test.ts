import "fake-indexeddb/auto";
import { create } from "@bufbuild/protobuf";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialEditorState } from "@/components/MemoEditor/edit/initialState";
import { cacheService } from "@/components/MemoEditor/edit/services/cacheService";
import { memoService } from "@/components/MemoEditor/edit/services/memoService";
import { closeOfflineDatabaseForTests, OUTBOX_FILES_STORE, withStore } from "@/lib/offline/db";
import { clearDrafts, readDraft } from "@/lib/offline/drafts";
import { enqueueMemo, loadOutbox, removeOutboxRecord, resetOutboxForTests, setOutboxUser } from "@/lib/offline/outbox";
import { clearReadingCopy } from "@/lib/offline/reading-copy";
import { showErrorToast } from "@/lib/toast";
import { AttachmentSchema, MotionMediaSchema } from "@/types/proto/api/attachment_service_pb";
import { CreateMemoRequestSchema, LocationSchema, MemoRelationSchema, Visibility } from "@/types/proto/api/memo_service_pb";

vi.mock("@/lib/toast", () => ({ showErrorToast: vi.fn() }));

const key = cacheService.key("users/alice", "new:home");
const local = (name: string, type: string) => ({
  file: new File(["abc"], name, { type, lastModified: 123 }),
  previewUrl: `blob:old-${name}`,
});
const restore = () => cacheService.restore(key, (file) => `blob:new-${file.name}`);
const fileKeys = () => withStore(OUTBOX_FILES_STORE, "readonly", (store) => store.getAllKeys());

describe("complete editor drafts", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    closeOfflineDatabaseForTests();
    localStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetOutboxForTests();
    cacheService.clearAll();
    vi.unstubAllGlobals();
  });

  it("restores mixed files, attachment order, relations and custom times without the reading copy", async () => {
    const image = {
      ...local("photo.png", "image/png"),
      attachmentId: "inline",
      motionMedia: create(MotionMediaSchema, { groupId: "pair" }),
    };
    const drawing = { ...local("art.canvas.png", "image/png"), replaces: "attachments/art" };
    const audio = { ...local("voice.webm", "audio/webm"), origin: "audio_recording" as const, audioMeta: { durationSeconds: 12 } };
    const relation = create(MemoRelationSchema, { relatedMemo: { name: "memos/source" } });
    const location = create(LocationSchema, { latitude: 1, longitude: 2 });
    const draft = {
      content: "![image](/file/attachments/inline)",
      localFiles: [image, drawing, audio],
      attachments: [create(AttachmentSchema, { name: drawing.replaces })],
      attachmentOrder: [audio.previewUrl, drawing.replaces, image.previewUrl],
      relations: [relation],
      visibility: Visibility.SPACE,
      space: "spaces/work",
      location,
      createTime: new Date(12345),
      updateTime: new Date(23456),
    };
    cacheService.saveNow(key, draft);
    await restore();
    expect(localStorage.getItem(key)).toBeNull();
    await clearReadingCopy();
    closeOfflineDatabaseForTests();
    expect(await cacheService.restore("users/bob-new:home", vi.fn())).toBeUndefined();
    const state = initialEditorState({ draftKey: key, draft: await restore(), canChooseSpace: true, defaultCreateTime: new Date() });
    expect(state.content).toBe(draft.content);
    expect(state.metadata).toMatchObject({
      relations: [relation],
      attachments: draft.attachments,
      location,
      visibility: Visibility.SPACE,
      space: "spaces/work",
    });
    expect(state.timestamps).toEqual({ createTime: draft.createTime, updateTime: draft.updateTime });
    expect(state.attachmentOrder).toEqual(["blob:new-voice.webm", drawing.replaces, "blob:new-photo.png"]);
    expect(state.localFiles[0]).toMatchObject({ attachmentId: "inline", motionMedia: image.motionMedia });
    expect(state.localFiles[1].replaces).toBe(drawing.replaces);
    expect(state.localFiles[2]).toMatchObject({ origin: "audio_recording", audioMeta: audio.audioMeta });
    expect(state.localFiles[2].file).toMatchObject({ name: "voice.webm", type: "audio/webm", lastModified: 123, size: 3 });
    expect(new Uint8Array((await readDraft(key)).files.get("inline")!.data)).toEqual(new Uint8Array([97, 98, 99]));
  });

  it("reuses the bytes of a file-only draft in the outbox and frees them after sync", async () => {
    const file = local("test.txt", "text/plain");
    cacheService.saveNow(key, { content: "", attachments: [], localFiles: [file] });
    const draft = await restore();
    const ids = await fileKeys();
    expect(ids).toHaveLength(1);
    const state = initialEditorState({ draftKey: key, draft });
    const reread = vi.fn(() => Promise.reject(new Error("file was read twice")));
    Object.defineProperty(state.localFiles[0].file, "arrayBuffer", { value: reread });
    await loadOutbox();
    setOutboxUser("users/alice");
    const result = await memoService.save(
      state,
      {},
      {
        canQueueMemo: () => true,
        getMemo: vi.fn(),
        updateMemo: vi.fn(),
        createMemo: (memo, _, files) => enqueueMemo(create(CreateMemoRequestSchema, { memo }), "users/alice", files),
      },
    );
    cacheService.clear(key);
    expect(await restore()).toBeUndefined();
    expect(reread).not.toHaveBeenCalled();
    expect(await fileKeys()).toEqual(ids);
    await removeOutboxRecord(result.memoName.slice("memos/".length));
    expect(await fileKeys()).toEqual([]);
  });

  it("drops removed files and never resurrects a discarded draft behind a pending write", async () => {
    const first = local("one", "text/plain");
    const second = local("two", "text/plain");
    cacheService.saveNow(key, { content: "", attachments: [], localFiles: [first, second] });
    cacheService.saveNow(key, { content: "", attachments: [], localFiles: [second] });
    expect((await restore())?.localFiles).toHaveLength(1);
    expect(await fileKeys()).toHaveLength(1);
    cacheService.saveNow(key, { content: "", attachments: [], localFiles: [first] });
    cacheService.clear(key);
    expect(await restore()).toBeUndefined();
    expect(await fileKeys()).toEqual([]);
  });

  it("keeps a draft's files through the outbox sweep and removes them on sign-out", async () => {
    const file = local("old.txt", "text/plain");
    cacheService.saveNow(key, { content: "", attachments: [], localFiles: [file] });
    await restore();
    const [stored] = (await readDraft(key)).files.values();
    await withStore(OUTBOX_FILES_STORE, "readwrite", (store) => store.put({ ...stored, storedAt: 1 }));
    await loadOutbox();
    expect((await restore())?.localFiles).toHaveLength(1);
    const other = cacheService.key("users/alice-work", "new:home");
    cacheService.saveNow(other, { content: "another account", attachments: [] });
    await cacheService.restore(other, vi.fn());
    expect(await cacheService.countForSignOut("users/alice")).toBe(1);
    await clearDrafts("users/alice");
    expect((await cacheService.restore(other, vi.fn()))?.content).toBe("another account");
    expect(await restore()).toBeUndefined();
    expect(await fileKeys()).toEqual([]);
  });

  it("warns when a file cannot be read and keeps the latest text and previously saved files", async () => {
    const good = local("good", "text/plain");
    const broken = local("bad", "text/plain");
    Object.defineProperty(broken.file, "arrayBuffer", {
      value: async () => {
        throw new Error("read failed");
      },
    });
    cacheService.saveNow(key, { content: "before", attachments: [], localFiles: [good] });
    await restore();
    cacheService.saveNow(key, { content: "latest", attachments: [], localFiles: [good, broken] });
    const draft = await restore();
    expect(draft?.content).toBe("latest");
    expect(draft?.localFiles?.map((entry) => entry.file.name)).toEqual(["good"]);
    expect(showErrorToast).toHaveBeenCalledTimes(1);
  });
});
