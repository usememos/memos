import { useEffect, useRef, useState } from "react";
import type { Location, Memo } from "@/types/proto/api/memo_service_pb";
import { Visibility } from "@/types/proto/api/memo_service_pb";
import { cacheService, memoService } from "../services";
import { useEditorContext } from "../state";
import type { EditorController } from "../types/editorController";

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

interface UseMemoInitOptions {
  editorRef: React.RefObject<EditorController | null>;
  memo?: Memo;
  cacheKey?: string;
  username: string;
  autoFocus?: boolean | (() => boolean);
  defaultVisibility?: Visibility;
  defaultCreateTime?: Date;
  defaultLocation?: Location;
  canChooseSpace?: boolean;
}

export const useMemoInit = ({
  editorRef,
  memo,
  cacheKey,
  username,
  autoFocus,
  defaultVisibility,
  defaultCreateTime,
  defaultLocation,
  canChooseSpace = false,
}: UseMemoInitOptions) => {
  const { actions, dispatch } = useEditorContext();
  const initializedRef = useRef(false);
  const [isInitialized, setIsInitialized] = useState(false);

  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    const key = cacheService.key(username, cacheKey);

    if (memo) {
      const initialState = memoService.fromMemo(memo);
      cacheService.clear(key);
      dispatch(actions.initMemo(initialState));
    } else {
      const cachedDraft = cacheService.loadDraft(key);
      if (cachedDraft.content) {
        dispatch(actions.setContent(cachedDraft.content));
      }
      if (cachedDraft.attachments.length > 0) {
        dispatch(actions.setMetadata({ attachments: cachedDraft.attachments }));
      }
      dispatch(actions.setMetadata({ location: cachedDraft.location === null ? undefined : (cachedDraft.location ?? defaultLocation) }));
      const visibility = cachedDraft.visibility ?? defaultVisibility;
      if (visibility !== undefined) {
        dispatch(actions.setMetadata({ visibility }));
      }
      if (canChooseSpace) {
        dispatch(actions.setMetadata({ space: cachedDraft.space }));
      }
      if (defaultCreateTime) {
        dispatch(actions.setTimestamps({ createTime: defaultCreateTime, updateTime: defaultCreateTime }));
      }
    }

    const cachedCursor = cacheService.loadCursor(key);
    let restoreCursorTimer: ReturnType<typeof setTimeout> | undefined;
    if (autoFocus || cachedCursor !== undefined) {
      restoreCursorTimer = setTimeout(() => {
        if (cachedCursor !== undefined) {
          editorRef.current?.setCursor(cachedCursor);
        }
        if (typeof autoFocus === "function" ? autoFocus() : autoFocus) {
          editorRef.current?.focus();
        }
      }, 100);
    }

    setIsInitialized(true);
    return () => {
      if (restoreCursorTimer) {
        clearTimeout(restoreCursorTimer);
      }
    };
  }, [
    memo,
    cacheKey,
    username,
    autoFocus,
    defaultVisibility,
    defaultCreateTime,
    defaultLocation,
    canChooseSpace,
    actions,
    dispatch,
    editorRef,
  ]);

  return { isInitialized };
};
