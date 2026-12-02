import { equals } from "@bufbuild/protobuf";
import { useCallback, useEffect, useRef } from "react";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";
import { LocationSchema, type Memo } from "@/types/proto/api/memo_service_pb";
import { memoUpdateTimeKey } from "../initialState";
import { cacheService, type EditorDraft, memoService } from "../services";
import { type EditorState, useEditorStore } from "../state";

/** The persisted shape of the editor's saveable state, shared with the server auto-save. */
export const editorDraftFromState = ({ content, metadata }: Pick<EditorState, "content" | "metadata">): EditorDraft => ({
  content,
  attachments: metadata.attachments,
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
  pristine: editorDraftFromState(memoService.fromMemo(memo)),
});

const sameDraft = (left: EditorDraft, right: EditorDraft): boolean =>
  left.content === right.content &&
  left.space === right.space &&
  left.visibility === right.visibility &&
  (left.location === right.location || (!!left.location && !!right.location && equals(LocationSchema, left.location, right.location))) &&
  left.attachments.length === right.attachments.length &&
  left.attachments.every((attachment, index) => {
    const other = right.attachments[index];
    return other !== undefined && equals(AttachmentSchema, attachment, other);
  });

/**
 * Stores a draft, soon (`cacheService.save`) or at once (`saveNow`). The draft of an edit is
 * stamped with the version it was written against, and is dropped while nothing differs from
 * the memo: there is then nothing to recover.
 */
function writeDraft(key: string, draft: EditorDraft, base: EditDraftBase | undefined, store: (key: string, draft: EditorDraft) => void) {
  if (!base) store(key, draft);
  else if (sameDraft(draft, base.pristine)) cacheService.clear(key);
  else store(key, { ...draft, baseUpdateTime: base.baseUpdateTime });
}

/**
 * Persists the editor's content and already-uploaded attachments to localStorage
 * as a draft. Subscribes to the editor store directly rather than taking draft
 * state as props, so the component that mounts this hook does not re-render on
 * every keystroke.
 *
 * With `edit`, the draft is the draft of an edit of a saved memo: it is stamped with the
 * memo's update time, and it is only kept while it differs from the memo.
 */
export const useAutoSave = (key: string, enabled = true, edit?: EditDraftBase) => {
  const store = useEditorStore();
  const latestDraftRef = useRef<EditorDraft>(editorDraftFromState(store.getState()));
  const discardedDraftRef = useRef<EditorDraft | undefined>(undefined);
  // Read through a ref: the base is fixed for the life of an edit, and is not a reason to re-subscribe.
  const editRef = useRef(edit);
  editRef.current = edit;

  useEffect(() => {
    if (!enabled) return;

    const persist = (draft: EditorDraft) => {
      latestDraftRef.current = draft;
      if (discardedDraftRef.current !== undefined && !sameDraft(discardedDraftRef.current, draft)) {
        discardedDraftRef.current = undefined;
      }
      writeDraft(key, draft, editRef.current, cacheService.save);
    };

    // Persist the current draft on mount/enable, then on every relevant change.
    persist(editorDraftFromState(store.getState()));
    return store.subscribe(() => {
      const draft = editorDraftFromState(store.getState());
      if (!sameDraft(draft, latestDraftRef.current)) {
        persist(draft);
      }
    });
  }, [store, key, enabled]);

  // "Keep draft" moves an edit onto the memo's newer version without changing a word of it.
  // The stored draft still carries the older stamp, and would raise the same question again
  // in the next editor, so it is written again at once.
  const baseTime = edit?.baseUpdateTime;
  const writtenBaseRef = useRef(baseTime);
  useEffect(() => {
    if (!enabled || baseTime === writtenBaseRef.current) return;
    writtenBaseRef.current = baseTime;
    writeDraft(key, latestDraftRef.current, editRef.current, cacheService.saveNow);
  }, [key, enabled, baseTime]);

  useEffect(() => {
    if (!enabled) return;

    const flushDraft = () => {
      if (discardedDraftRef.current && sameDraft(discardedDraftRef.current, latestDraftRef.current)) {
        return;
      }

      writeDraft(key, latestDraftRef.current, editRef.current, cacheService.saveNow);
    };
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
  }, [store, key, enabled]);

  const discardDraft = useCallback(() => {
    discardedDraftRef.current = latestDraftRef.current;
    cacheService.clear(key);
  }, [key]);

  return { discardDraft };
};
