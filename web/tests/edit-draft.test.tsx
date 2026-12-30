import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editDraftBaseOf, useAutoSave } from "@/components/MemoEditor/edit/hooks/useAutoSave";
import { useMemoSave } from "@/components/MemoEditor/edit/hooks/useMemoSave";
import { initialEditorState, memoUpdateTimeKey } from "@/components/MemoEditor/edit/initialState";
import { memoService } from "@/components/MemoEditor/edit/services";
import { cacheService } from "@/components/MemoEditor/edit/services/cacheService";
import { EditorProvider, useEditorContext } from "@/components/MemoEditor/edit/state";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";
import {
  LocationSchema,
  type Memo,
  MemoRelation_Type,
  MemoRelationSchema,
  MemoSchema,
  Visibility,
} from "@/types/proto/api/memo_service_pb";

const KEY = cacheService.key("users/alice", "edit:memos/abc");
const SAVED_AT = new Date("2026-11-29T08:00:00Z");

const memoOf = (overrides: Partial<Memo> = {}): Memo => ({
  ...create(MemoSchema, {
    name: "memos/abc",
    content: "as saved",
    visibility: Visibility.PRIVATE,
    updateTime: timestampFromDate(SAVED_AT),
  }),
  ...overrides,
});

describe("the draft of an edit", () => {
  beforeEach(() => {
    localStorage.clear();
    cacheService.clearAll();
  });

  afterEach(() => {
    localStorage.clear();
  });

  describe("when an edit starts", () => {
    it("starts from the memo when no draft was left behind", () => {
      const state = initialEditorState({ memo: memoOf(), draftKey: KEY });

      expect(state.content).toBe("as saved");
      expect(state.restoredEditDraft).toBeUndefined();
    });

    it("restores the text of an edit that was not finished", () => {
      const memo = memoOf();
      cacheService.saveNow(KEY, { content: "typed before the reload", attachments: [], baseUpdateTime: memoUpdateTimeKey(memo) });

      const state = initialEditorState({ memo, draftKey: KEY });

      expect(state.content).toBe("typed before the reload");
      // Written against the version the memo still has: nothing to choose.
      expect(state.restoredEditDraft).toEqual({ memoChanged: false, baseUpdateTime: memoUpdateTimeKey(memo) });
    });

    it("says so when the memo was saved again after the draft was started", () => {
      cacheService.saveNow(KEY, { content: "my draft", attachments: [], baseUpdateTime: memoUpdateTimeKey(memoOf()) });
      const savedElsewhere = memoOf({
        content: "edited on another device",
        updateTime: timestampFromDate(new Date("2026-11-29T09:00:00Z")),
      });

      const state = initialEditorState({ memo: savedElsewhere, draftKey: KEY });

      // The draft is shown, and the user is asked which to keep. Nothing is overwritten silently.
      expect(state.content).toBe("my draft");
      // It keeps the stamp of the version it was written against, so the question survives a reload.
      expect(state.restoredEditDraft).toEqual({ memoChanged: true, baseUpdateTime: memoUpdateTimeKey(memoOf()) });
    });

    it("keeps a draft that emptied the memo", () => {
      const memo = memoOf();
      cacheService.saveNow(KEY, { content: "", attachments: [], baseUpdateTime: memoUpdateTimeKey(memo) });

      expect(initialEditorState({ memo, draftKey: KEY }).content).toBe("");
    });

    it("drops anything under the key that is not the draft of an edit", () => {
      cacheService.saveNow(KEY, { content: "left by an older version", attachments: [] });

      const state = initialEditorState({ memo: memoOf(), draftKey: KEY });

      expect(state.content).toBe("as saved");
      expect(cacheService.has(KEY)).toBe(false);
    });
  });

  describe("while the edit is open", () => {
    let api: {
      dispatch: ReturnType<typeof useEditorContext>["dispatch"];
      actions: ReturnType<typeof useEditorContext>["actions"];
      discardDraft: () => void;
    };

    const Probe = ({ memo }: { memo: Memo }) => {
      const { dispatch, actions } = useEditorContext();
      const { discardDraft } = useAutoSave(KEY, true, editDraftBaseOf(memo));
      api = { dispatch, actions, discardDraft };
      return null;
    };

    const open = (memo: Memo) =>
      render(
        <EditorProvider initialEditorState={initialEditorState({ memo, draftKey: KEY })}>
          <Probe memo={memo} />
        </EditorProvider>,
      );

    it("keeps no draft for an edit that changed nothing", () => {
      const view = open(memoOf());
      view.unmount();

      expect(cacheService.has(KEY)).toBe(false);
    });

    it("keeps what was typed, stamped with the version it was typed against", () => {
      const memo = memoOf();
      const view = open(memo);
      act(() => api.dispatch(api.actions.updateContent("typed into the edit")));
      // Closing the page flushes the draft at once.
      view.unmount();

      const draft = cacheService.loadDraft(KEY);
      expect(draft.content).toBe("typed into the edit");
      expect(draft.baseUpdateTime).toBe(memoUpdateTimeKey(memo));
    });

    it("keeps a timestamp-only change and leaves an untouched server timestamp alone", () => {
      const memo = memoOf();
      const date = new Date("2024-01-01T12:00:00Z");
      const view = open(memo);
      act(() => api.dispatch(api.actions.setTimestamps({ createTime: date })));
      view.unmount();
      expect(cacheService.loadDraft(KEY).updateTime).toBeUndefined();
      const state = initialEditorState({ memo, draftKey: KEY });
      expect(state.timestamps).toEqual({ createTime: date, updateTime: SAVED_AT });
    });

    it("follows an audience changed elsewhere when only the text was edited", () => {
      const view = open(memoOf({ visibility: Visibility.SPACE, space: "spaces/club" }));
      act(() => api.dispatch(api.actions.updateContent("typed before the reload")));
      view.unmount();

      const madePrivate = memoOf({ visibility: Visibility.PRIVATE, space: "" });
      const state = initialEditorState({ memo: madePrivate, draftKey: KEY });

      expect(state.content).toBe("typed before the reload");
      expect(state.metadata).toMatchObject({ visibility: Visibility.PRIVATE, space: undefined });
    });

    it("keeps an audience chosen in the edit", () => {
      const view = open(memoOf({ visibility: Visibility.SPACE, space: "spaces/club" }));
      act(() => api.dispatch(api.actions.setMetadata({ visibility: Visibility.PROTECTED, space: undefined })));
      view.unmount();

      const movedElsewhere = memoOf({ visibility: Visibility.SPACE, space: "spaces/family" });
      const state = initialEditorState({ memo: movedElsewhere, draftKey: KEY });

      expect(state.metadata).toMatchObject({ visibility: Visibility.PROTECTED, space: undefined });
    });

    it("follows files, links and a location changed elsewhere when only the text was edited", () => {
      const view = open(memoOf());
      act(() => api.dispatch(api.actions.updateContent("typed before the reload")));
      view.unmount();

      const changedElsewhere = memoOf({
        attachments: [create(AttachmentSchema, { name: "attachments/ticket" })],
        relations: [
          create(MemoRelationSchema, {
            memo: { name: "memos/abc" },
            relatedMemo: { name: "memos/other" },
            type: MemoRelation_Type.REFERENCE,
          }),
        ],
        location: create(LocationSchema, { placeholder: "Rome", latitude: 41.9, longitude: 12.5 }),
      });
      const state = initialEditorState({ memo: changedElsewhere, draftKey: KEY });

      expect(state.content).toBe("typed before the reload");
      expect(state.metadata.attachments).toEqual(changedElsewhere.attachments);
      expect(state.metadata.relations).toEqual(changedElsewhere.relations);
      expect(state.metadata.location).toEqual(changedElsewhere.location);
    });

    it("follows a file added elsewhere after the edit saved one of its own", () => {
      const uploaded = create(AttachmentSchema, { name: "attachments/ticket" });
      const view = open(memoOf({ attachments: [{ ...uploaded, memo: "memos/abc" }] }));
      // The editor still holds the file as the upload answered it, without the memo's name.
      act(() => api.dispatch(api.actions.setMetadata({ attachments: [uploaded] })));
      act(() => api.dispatch(api.actions.updateContent("typed after the save")));
      view.unmount();

      const added = create(AttachmentSchema, { name: "attachments/map" });
      const state = initialEditorState({ memo: memoOf({ attachments: [uploaded, added] }), draftKey: KEY });

      expect(state.metadata.attachments).toEqual([uploaded, added]);
    });

    it("keeps a file and a location removed in the edit", () => {
      const memo = memoOf({
        attachments: [create(AttachmentSchema, { name: "attachments/ticket" })],
        location: create(LocationSchema, { placeholder: "Rome", latitude: 41.9, longitude: 12.5 }),
      });
      const view = open(memo);
      act(() => api.dispatch(api.actions.setMetadata({ attachments: [], location: undefined })));
      view.unmount();

      const state = initialEditorState({ memo, draftKey: KEY });

      expect(state.metadata.attachments).toEqual([]);
      expect(state.metadata.location).toBeUndefined();
    });

    it("drops the draft again when the text is put back as it was", () => {
      const view = open(memoOf());
      act(() => api.dispatch(api.actions.updateContent("changed")));
      act(() => api.dispatch(api.actions.updateContent("as saved")));
      view.unmount();

      expect(cacheService.has(KEY)).toBe(false);
    });

    it("leaves nothing behind once the edit is saved or cancelled", () => {
      const view = open(memoOf());
      act(() => api.dispatch(api.actions.updateContent("about to be saved")));
      act(() => api.discardDraft());
      view.unmount();

      expect(cacheService.has(KEY)).toBe(false);
    });

    it("leaves nothing behind once a save has reset the editor", async () => {
      vi.spyOn(memoService, "save").mockResolvedValue({ hasChanges: true, memoName: "memos/abc" } as Awaited<
        ReturnType<typeof memoService.save>
      >);
      const memo = memoOf();
      let save!: () => Promise<void>;
      const SavingProbe = () => {
        const { discardDraft } = useAutoSave(KEY, true, editDraftBaseOf(memo));
        save = useMemoSave({ memoName: memo.name, discardDraft });
        const { dispatch, actions } = useEditorContext();
        api = { dispatch, actions, discardDraft };
        return null;
      };
      const view = render(
        <QueryClientProvider client={new QueryClient()}>
          <EditorProvider initialEditorState={initialEditorState({ memo, draftKey: KEY })}>
            <SavingProbe />
          </EditorProvider>
        </QueryClientProvider>,
      );
      act(() => api.dispatch(api.actions.updateContent("about to be saved")));

      await act(async () => save());
      view.unmount();

      expect(cacheService.has(KEY)).toBe(false);
      vi.restoreAllMocks();
    });
  });
});
