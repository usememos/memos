import { timestampDate } from "@bufbuild/protobuf/wkt";
import { pick } from "lodash-es";
import { type Location, type Memo, Visibility } from "@/types/proto/api/memo_service_pb";
import type { User } from "@/types/proto/api/user_service_pb";
import { isCreatorOrInstanceAdmin } from "@/utils/user";
import { cacheService, type EditorDraft } from "./services/cacheService";
import { memoService } from "./services/memoService";
import { createInitialState, type EditorState } from "./state/types";

/**
 * Whether a session may place the memo in a Space of its own. Replies are never placed
 * independently: a comment's Space is its parent's. An edited top-level memo can change
 * its Space; a new one can unless its host fixes the target, such as composing inside a
 * Space.
 */
export const canChooseSpaceFor = ({
  memo,
  currentUser,
  parentMemoName,
  defaultSpace,
}: {
  memo?: Memo;
  currentUser: User | undefined;
  parentMemoName?: string;
  defaultSpace?: string;
}): boolean => (memo ? !memo.parent && isCreatorOrInstanceAdmin(memo, currentUser) : !parentMemoName && !defaultSpace);

/**
 * The audience a new memo starts with, taken from where it is written: a comment takes
 * its parent's, a memo composed into a Space is for the Space's members, and anything
 * else takes the author's own default. The Space audience needs the parent's Space, which
 * only its members are given: without it the comment falls back to the author's default.
 */
export const defaultVisibilityFor = ({
  userDefault,
  space,
  parent,
}: {
  userDefault?: Visibility;
  /** The Space a new top-level memo is composed into. */
  space?: string;
  /** The memo a comment is written on, when a query holds it. */
  parent?: Pick<Memo, "visibility" | "space">;
}): Visibility | undefined => {
  if (!parent) return space ? Visibility.SPACE : userDefault;
  if (parent.visibility === Visibility.SPACE) return parent.space ? Visibility.SPACE : userDefault;
  return parent.visibility === Visibility.VISIBILITY_UNSPECIFIED ? userDefault : parent.visibility;
};

export interface InitialEditorStateOptions {
  /** The memo being edited. */
  memo?: Memo;
  /** The persisted draft's key, for a new memo or comment. */
  draftKey: string;
  draft?: EditorDraft;
  initialFocusMode?: boolean;
  defaultVisibility?: Visibility;
  defaultCreateTime?: Date;
  defaultLocation?: Location;
  /** Whether the draft may carry a Space of its own; a comment's Space is its parent's. */
  canChooseSpace?: boolean;
}

/** A memo's update time as the string an edit draft is stamped with. */
export const memoUpdateTimeKey = (memo: Pick<Memo, "updateTime">): string =>
  memo.updateTime ? timestampDate(memo.updateTime).toISOString() : "";

/**
 * The draft store's first state, computed once when editing starts: the memo's own
 * fields for an edit, otherwise the persisted draft under `draftKey` over the host's
 * defaults. A cached `null` location is one the user removed, so the default does not
 * come back.
 */
export function initialEditorState({
  memo,
  draftKey,
  draft = cacheService.loadDraft(draftKey),
  initialFocusMode = false,
  defaultVisibility,
  defaultCreateTime,
  defaultLocation,
  canChooseSpace = false,
}: InitialEditorStateOptions): EditorState {
  const base = createInitialState(initialFocusMode);
  const restored = {
    localFiles: draft.localFiles ?? [],
    attachmentOrder: draft.attachmentOrder ?? [],
    drawingNeedsMemoUpdate: draft.drawingNeedsMemoUpdate,
  };
  if (memo) {
    const fromMemo = memoService.fromMemo(memo);
    // An edit that was not finished, because the page reloaded or the server went away, left
    // its draft behind. It is restored over the memo; a draft with no base time is not one
    // of these and is dropped.
    if (draft.baseUpdateTime === undefined) {
      if (cacheService.has(draftKey)) cacheService.clear(draftKey);
      return { ...base, ...fromMemo };
    }
    // Another device may have added a file since.
    const untouched: Partial<EditorState["metadata"]> = pick(fromMemo.metadata, draft.untouched ?? []);
    return {
      ...base,
      ...fromMemo,
      ...restored,
      timestamps: {
        createTime: draft.createTime ?? fromMemo.timestamps.createTime,
        updateTime: draft.updateTime ?? fromMemo.timestamps.updateTime,
      },
      content: draft.content,
      metadata: {
        ...fromMemo.metadata,
        attachments: draft.attachments,
        relations: draft.relations ?? fromMemo.metadata.relations,
        location: draft.location === null ? undefined : (draft.location ?? fromMemo.metadata.location),
        ...untouched,
        visibility: draft.visibility ?? fromMemo.metadata.visibility,
        space: draft.space === null ? undefined : (draft.space ?? fromMemo.metadata.space),
      },
      restoredEditDraft: { memoChanged: draft.baseUpdateTime !== memoUpdateTimeKey(memo), baseUpdateTime: draft.baseUpdateTime },
    };
  }
  const visibility = draft.visibility ?? defaultVisibility ?? base.metadata.visibility;
  return {
    ...base,
    ...restored,
    content: draft.content,
    metadata: {
      ...base.metadata,
      relations: draft.relations ?? base.metadata.relations,
      attachments: draft.attachments.length > 0 ? draft.attachments : base.metadata.attachments,
      location: draft.location === null ? undefined : (draft.location ?? defaultLocation),
      visibility,
      space: canChooseSpace ? (draft.space ?? undefined) : undefined,
    },
    timestamps:
      draft.createTime === null
        ? {}
        : { createTime: draft.createTime ?? defaultCreateTime, updateTime: draft.updateTime ?? defaultCreateTime },
  };
}
