import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initialEditorState, memoUpdateTimeKey } from "@/components/MemoEditor/edit/initialState";
import { memoService } from "@/components/MemoEditor/edit/services/memoService";
import { createInitialState, type EditorState } from "@/components/MemoEditor/edit/state";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";
import { type Memo, MemoSchema, Visibility } from "@/types/proto/api/memo_service_pb";
import { clientSaveOperations as ops } from "./helpers/memo-save-operations";

const clients = vi.hoisted(() => ({
  getMemo: vi.fn(),
  updateMemo: vi.fn(),
  createMemo: vi.fn(),
}));

vi.mock("@/connect", () => ({
  attachmentServiceClient: { createAttachment: vi.fn() },
  memoServiceClient: clients,
}));

const file = (id: string) => create(AttachmentSchema, { name: `attachments/${id}`, filename: `${id}.txt` });

// The memo as one tab opened it for editing.
const opened = create(MemoSchema, {
  name: "memos/1",
  content: "Weekend trip plan",
  visibility: Visibility.PRIVATE,
  attachments: [file("map")],
  updateTime: timestampFromDate(new Date("2026-12-01T10:00:00Z")),
});

// The same memo after another tab saved it while the first tab's editor stayed open.
const savedElsewhere = (fields: Partial<Memo>) =>
  create(MemoSchema, { ...opened, updateTime: timestampFromDate(new Date("2026-12-01T10:05:00Z")), ...fields } as Parameters<
    typeof create<typeof MemoSchema>
  >[1]);

const editing = (memo: Memo, change: (state: EditorState) => EditorState = (state) => state): EditorState =>
  change({ ...createInitialState(), ...memoService.fromMemo(memo) });

const savedMask = () => new Set(clients.updateMemo.mock.calls[0][0].updateMask.paths as string[]);
const savedMemo = () => clients.updateMemo.mock.calls[0][0].memo as Memo;

describe("saving an edit after the memo was saved elsewhere", () => {
  beforeEach(() => {
    clients.getMemo.mockReset();
    clients.updateMemo.mockReset();
    clients.createMemo.mockReset();
    clients.updateMemo.mockImplementation(async ({ memo }: { memo: Memo }) => memo);
    clients.createMemo.mockImplementation(async ({ memo }: { memo: Memo }) => ({ ...memo, name: "memos/new" }));
  });

  it("keeps an attachment added elsewhere when only the text changed here", async () => {
    clients.getMemo.mockResolvedValue(savedElsewhere({ attachments: [file("map"), file("packing-list")] }));

    await memoService.save(
      editing(opened, (state) => ({ ...state, content: "Weekend trip plan on Saturday" })),
      { memoName: opened.name, baseMemo: opened },
      ops,
    );

    expect(savedMask()).toEqual(new Set(["content", "update_time"]));
    expect(savedMemo().content).toBe("Weekend trip plan on Saturday");
    // The time the edit began is not written back over the newer save.
    expect(savedMemo().updateTime).toBeUndefined();
  });

  it("keeps an attachment added elsewhere after this editor's own upload was saved", async () => {
    // The upload is in the draft as it was before the save bound it to the memo.
    const bound = create(AttachmentSchema, { ...file("map"), memo: opened.name });
    const saved = savedElsewhere({ attachments: [bound] });
    clients.getMemo.mockResolvedValue(savedElsewhere({ attachments: [bound, file("packing-list")] }));

    await memoService.save(
      editing(opened, (state) => ({ ...state, content: "Weekend trip plan on Saturday" })),
      { memoName: opened.name, baseMemo: saved },
      ops,
    );

    expect(savedMask()).not.toContain("attachments");
  });

  it("keeps a visibility changed elsewhere when only the text changed here", async () => {
    clients.getMemo.mockResolvedValue(savedElsewhere({ visibility: Visibility.PROTECTED }));

    await memoService.save(
      editing(opened, (state) => ({ ...state, content: "Weekend trip plan on Saturday" })),
      { memoName: opened.name, baseMemo: opened },
      ops,
    );

    expect(savedMask()).not.toContain("visibility");
  });

  it("saves an attachment removed here", async () => {
    clients.getMemo.mockResolvedValue(savedElsewhere({ content: "Weekend trip plan, edited elsewhere" }));

    await memoService.save(
      editing(opened, (state) => ({ ...state, metadata: { ...state.metadata, attachments: [] } })),
      { memoName: opened.name, baseMemo: opened },
      ops,
    );

    expect(savedMask()).toEqual(new Set(["attachments", "update_time"]));
    expect(savedMemo().attachments).toEqual([]);
  });

  it("saves this editor's value for a field changed on both sides", async () => {
    clients.getMemo.mockResolvedValue(
      savedElsewhere({ content: "Weekend trip plan, edited elsewhere", attachments: [file("map"), file("packing-list")] }),
    );

    await memoService.save(
      editing(opened, (state) => ({
        ...state,
        content: "Weekend trip plan on Saturday",
        metadata: { ...state.metadata, attachments: [file("map"), file("tickets")] },
      })),
      { memoName: opened.name, baseMemo: opened },
      ops,
    );

    expect(savedMask()).toEqual(new Set(["content", "attachments", "update_time"]));
    expect(savedMemo().content).toBe("Weekend trip plan on Saturday");
    expect(savedMemo().attachments.map((attachment) => attachment.name)).toEqual(["attachments/map", "attachments/tickets"]);
  });

  it("reports no changes when only the other tab changed the memo", async () => {
    clients.getMemo.mockResolvedValue(savedElsewhere({ visibility: Visibility.PROTECTED, attachments: [] }));

    const result = await memoService.save(editing(opened), { memoName: opened.name, baseMemo: opened }, ops);

    expect(result.hasChanges).toBe(false);
    expect(clients.updateMemo).not.toHaveBeenCalled();
  });

  it("diffs a draft restored after a reload against the memo it was restored over", async () => {
    const draftKey = "users/1:edit:memos/1";
    const restored = initialEditorState({
      memo: opened,
      draftKey,
      draft: {
        content: "Weekend trip plan on Saturday",
        attachments: opened.attachments,
        visibility: Visibility.PRIVATE,
        baseUpdateTime: memoUpdateTimeKey(opened),
      },
    });
    expect(restored.restoredEditDraft?.memoChanged).toBe(false);
    clients.getMemo.mockResolvedValue(
      savedElsewhere({ attachments: [file("map"), file("packing-list")], visibility: Visibility.PROTECTED }),
    );

    await memoService.save(restored, { memoName: opened.name, baseMemo: opened }, ops);

    expect(savedMask()).toEqual(new Set(["content", "update_time"]));
  });

  it("states the Space this editor shows when it chooses the Space audience after a move elsewhere", async () => {
    const inSpaceA = create(MemoSchema, { ...opened, space: "spaces/a" });
    clients.getMemo.mockResolvedValue(savedElsewhere({ space: "spaces/b" }));

    await memoService.save(
      editing(inSpaceA, (state) => ({ ...state, metadata: { ...state.metadata, visibility: Visibility.SPACE } })),
      { memoName: opened.name, baseMemo: inSpaceA },
      ops,
    );

    expect(savedMask()).toEqual(new Set(["space", "visibility"]));
    expect(savedMemo().space).toBe("spaces/a");
  });

  it("leaves text changed elsewhere out of a save that changes only the audience", async () => {
    clients.getMemo.mockResolvedValue(savedElsewhere({ content: "Weekend trip plan, edited elsewhere" }));
    const updateMemo = vi.spyOn(ops, "updateMemo");

    await memoService.save(
      editing(opened, (state) => ({ ...state, metadata: { ...state.metadata, visibility: Visibility.PROTECTED } })),
      { memoName: opened.name, baseMemo: opened },
      ops,
    );

    expect(savedMask()).toEqual(new Set(["visibility"]));
    // The update is also the caches' optimistic copy, so it carries no text from before.
    expect(updateMemo.mock.calls[0][0]).not.toHaveProperty("content");
    updateMemo.mockRestore();
  });

  it("creates a new memo with every field of the draft", async () => {
    const state = editing(create(MemoSchema, { content: "New plan", visibility: Visibility.PROTECTED, attachments: [file("map")] }));

    await memoService.save(state, {}, ops);

    expect(clients.getMemo).not.toHaveBeenCalled();
    const memo = clients.createMemo.mock.calls[0][0].memo as Memo;
    expect(memo.content).toBe("New plan");
    expect(memo.visibility).toBe(Visibility.PROTECTED);
    expect(memo.attachments.map((attachment) => attachment.name)).toEqual(["attachments/map"]);
  });
});
