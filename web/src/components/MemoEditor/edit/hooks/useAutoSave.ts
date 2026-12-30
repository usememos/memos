import { equals } from "@bufbuild/protobuf";
import { isEqual } from "lodash-es";
import { useCallback, useEffect, useRef } from "react";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";
import { LocationSchema, type Memo, MemoRelationSchema } from "@/types/proto/api/memo_service_pb";
import { memoUpdateTimeKey } from "../initialState";
import { cacheService, type EditorDraft, memoService } from "../services";
import { type EditorState, useEditorStore } from "../state";

type DraftState = Pick<EditorState, "content" | "metadata" | "timestamps"> &
  Partial<Pick<EditorState, "ui" | "localFiles" | "attachmentOrder" | "drawingNeedsMemoUpdate">>;

const draftFromState = (
  { content, metadata, timestamps, localFiles, attachmentOrder, drawingNeedsMemoUpdate, ui }: DraftState,
  defaultTime?: Date,
): EditorDraft => ({
  content,
  attachments: metadata.attachments,
  relations: metadata.relations,
  localFiles: ui?.pendingInlineFiles?.length
    ? [...(localFiles ?? []), ...ui.pendingInlineFiles.filter((file) => !localFiles?.some((local) => local.previewUrl === file.previewUrl))]
    : localFiles,
  attachmentOrder,
  drawingNeedsMemoUpdate,
  createTime: timestamps.createTime === defaultTime ? undefined : (timestamps.createTime ?? null),
  updateTime: timestamps.updateTime !== defaultTime ? timestamps.updateTime : undefined,
  location: metadata.location ?? null,
  space: metadata.space,
  visibility: metadata.visibility,
});

/**
 * What marks a draft as the draft of an edit: the memo's update time when the edit began,
 * and the memo's own fields, which the draft is compared with. An edit that changed nothing
 * keeps no draft.
 */
export interface EditDraftBase {
  baseUpdateTime: string;
  pristine: EditorDraft;
}

/** The draft base for editing `memo`, as it is when the edit begins. */
export const editDraftBaseOf = (memo: Memo): EditDraftBase => ({
  baseUpdateTime: memoUpdateTimeKey(memo),
  pristine: draftFromState(memoService.fromMemo(memo)),
});

const sameFiles = (left: EditorDraft, right: EditorDraft) =>
  left.localFiles === right.localFiles ||
  ((left.localFiles?.length ?? 0) === (right.localFiles?.length ?? 0) &&
    (left.localFiles ?? []).every((file, index) => file === right.localFiles?.[index]));

const sameDraft = (left: EditorDraft, right: EditorDraft): boolean =>
  left.content === right.content &&
  (left.createTime === null) === (right.createTime === null) &&
  left.createTime?.getTime() === right.createTime?.getTime() &&
  left.updateTime?.getTime() === right.updateTime?.getTime() &&
  Boolean(left.drawingNeedsMemoUpdate) === Boolean(right.drawingNeedsMemoUpdate) &&
  sameFiles(left, right) &&
  (left.attachmentOrder?.length ?? 0) === (right.attachmentOrder?.length ?? 0) &&
  (left.attachmentOrder ?? []).every((id, index) => id === right.attachmentOrder?.[index]) &&
  (left.relations?.length ?? 0) === (right.relations?.length ?? 0) &&
  (left.relations ?? []).every((relation, index) => {
    const other = right.relations?.[index];
    return other !== undefined && equals(MemoRelationSchema, relation, other);
  }) &&
  left.space === right.space &&
  left.visibility === right.visibility &&
  (left.location === right.location || (!!left.location && !!right.location && equals(LocationSchema, left.location, right.location))) &&
  left.attachments.length === right.attachments.length &&
  left.attachments.every((attachment, index) => {
    const other = right.attachments[index];
    return other !== undefined && equals(AttachmentSchema, attachment, other);
  });

const sameNames = <T>(left: readonly T[] = [], right: readonly T[] = [], nameOf: (item: T) => string | undefined) =>
  isEqual(left.map(nameOf).sort(), right.map(nameOf).sort());

/** The lists and the location an edit left as the memo has them. The order of files is kept apart, in `attachmentOrder`. */
const untouchedFields = (draft: EditorDraft, pristine: EditorDraft): EditorDraft["untouched"] => [
  ...(sameNames(draft.attachments, pristine.attachments, (attachment) => attachment.name) ? (["attachments"] as const) : []),
  ...(sameNames(draft.relations, pristine.relations, (relation) => relation.relatedMemo?.name) ? (["relations"] as const) : []),
  ...(isEqual(draft.location, pristine.location) ? (["location"] as const) : []),
];

/**
 * Stores a draft, soon (`cacheService.save`) or at once (`saveNow`). The draft of an edit is
 * stamped with the version it was written against, and is dropped while nothing differs from
 * the memo: there is then nothing to recover.
 */
function writeDraft(key: string, draft: EditorDraft, base: EditDraftBase | undefined, store: (key: string, draft: EditorDraft) => void) {
  if (!base) store(key, draft);
  else if (sameDraft(draft, base.pristine)) cacheService.clear(key);
  else {
    // An untouched audience is left out, so the restored draft takes the memo's own: another
    // device may have made the memo private since.
    const audienceChanged = draft.visibility !== base.pristine.visibility || draft.space !== base.pristine.space;
    store(key, {
      ...draft,
      untouched: untouchedFields(draft, base.pristine),
      visibility: audienceChanged ? draft.visibility : undefined,
      space: audienceChanged ? (draft.space ?? null) : undefined,
      baseUpdateTime: base.baseUpdateTime,
      createTime: draft.createTime?.getTime() !== base.pristine.createTime?.getTime() ? draft.createTime : undefined,
      updateTime: draft.updateTime?.getTime() !== base.pristine.updateTime?.getTime() ? draft.updateTime : undefined,
    });
  }
}

/**
 * Persists the complete draft, including local files. Subscribes to the editor store directly rather than taking draft
 * state as props, so the component that mounts this hook does not re-render on
 * every keystroke.
 *
 * With `edit`, the draft is the draft of an edit of a saved memo: it is stamped with the
 * memo's update time, and it is only kept while it differs from the memo.
 */
export const useAutoSave = (key: string, enabled = true, edit?: EditDraftBase, defaultTime?: Date) => {
  const store = useEditorStore();
  const defaultTimeRef = useRef(defaultTime);
  defaultTimeRef.current = defaultTime;
  const latestDraftRef = useRef<EditorDraft>(draftFromState(store.getState(), defaultTime));
  // Read through a ref: a new base is not a reason to re-subscribe.
  const editRef = useRef(edit);
  editRef.current = edit;

  useEffect(() => {
    if (!enabled) return;

    // An idle editor must not overwrite a newer draft from another tab on pagehide.
    const onChange = () => {
      const draft = draftFromState(store.getState(), defaultTimeRef.current);
      const previous = latestDraftRef.current;
      if (sameDraft(draft, previous)) return;
      latestDraftRef.current = draft;
      writeDraft(key, draft, editRef.current, sameFiles(draft, previous) ? cacheService.save : cacheService.saveNow);
    };
    onChange();
    return store.subscribe(onChange);
  }, [store, key, enabled]);

  // "Keep draft" moves an edit onto the memo's newer version without changing a word of it.
  // The stored draft still carries the older stamp, and would raise the same question again
  // in the next editor, so it is written again at once. So is a draft whose session stays open
  // after a save: it may be back at the old text, which only now differs from the memo.
  const writtenBaseRef = useRef(edit);
  useEffect(() => {
    if (!enabled || edit === writtenBaseRef.current) return;
    writtenBaseRef.current = edit;
    writeDraft(key, latestDraftRef.current, edit, cacheService.saveNow);
  }, [key, enabled, edit]);

  useEffect(() => {
    if (!enabled) return;

    const flushDraft = () => cacheService.flush(key);
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushDraft();
      }
    };

    window.addEventListener("pagehide", flushDraft);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      // Flush on unmount (e.g. editor closes) to ensure the draft is persisted
      // before the component is torn down — distinct from the visibility flush above.
      flushDraft();
      window.removeEventListener("pagehide", flushDraft);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [key, enabled]);

  const discardDraft = useCallback(() => {
    cacheService.clear(key);
  }, [key]);

  return { discardDraft };
};
