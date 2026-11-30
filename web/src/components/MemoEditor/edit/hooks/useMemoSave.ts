import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useNewMemo } from "@/contexts/NewMemoContext";
import { attachmentKeys } from "@/hooks/useAttachmentQueries";
import { memoDetailQueryOptions, useCreateMemo, useUpdateMemo } from "@/hooks/useMemoQueries";
import { userKeys, userUsageQueryOptions } from "@/hooks/useUserQueries";
import { describeQuota, handleError } from "@/lib/error";
import { findSizeLimitRefusal } from "@/lib/offline/limits";
import { canQueueMemo, getOutboxUser, getPendingMemo, updateQueuedMemo } from "@/lib/offline/outbox";
import { requestOutboxDrain } from "@/lib/offline/outbox-drain";
import { getReachability } from "@/lib/offline/reachability";
import { extractMemoIdFromName } from "@/lib/resource-names";
import { showErrorToast, toast } from "@/lib/toast";
import type { Attachment } from "@/types/proto/api/attachment_service_pb";
import type { Memo, Visibility } from "@/types/proto/api/memo_service_pb";
import { useTranslate } from "@/utils/i18n";
import { type EditorDraft, errorService, memoService, validationService } from "../services";
import { DrawingNotSavedError, DrawingSavedError, type MemoSaveOperations, mergeUploadedAttachments } from "../services/memoService";
import { useEditorContext } from "../state";
import { renameUploadedKeys } from "../utils/attachmentOrder";
import { restampDefaultCreateTime } from "../utils/deriveDefaultCreateTime";
import { editorDraftFromState } from "./useAutoSave";

interface UseMemoSaveOptions {
  memoName?: string;
  /** The memo as the edit began: a save sends only the fields the draft changed from it. */
  baseMemo?: Memo;
  /** Hears the memo a retry diffs against when a save landed but the session stays open. */
  onBaseMemoChange?: (memo: Memo) => void;
  parentMemoName?: string;
  /** The parent's Space, where a comment shared with a Space is filed. */
  parentSpace?: string;
  defaultSpace?: string;
  spaceTitle?: string;
  defaultVisibility?: Visibility;
  defaultCreateTime?: Date;
  discardDraft: () => void;
  onConfirm?: (memoName: string) => void;
  onCancel?: () => void;
  /**
   * A save started by the auto-save timer. It still writes through the same pipeline, but
   * keeps the session open and quiet: no reset, no confirm, no "nothing changed" toast.
   */
  background?: boolean;
  /**
   * Reports a successful background save so the session can follow the memo it just created.
   * `submitted` is the draft that was sent, which is the new base the recovery draft compares
   * against even if the user typed more while the request was in flight.
   */
  onBackgroundSaved?: (memoName: string, updateTime: Memo["updateTime"] | undefined, submitted: EditorDraft) => void;
  /**
   * A background save already wrote the current text. An explicit save then has nothing to
   * diff and should commit the memo instead of reporting "no changes detected".
   */
  alreadySaved?: boolean;
  /**
   * Reports local files a save moved onto the memo as attachments, so an open drawing can
   * follow its target. `canReplace` is true for uploaded files and false for queued ones.
   */
  onFilesAdopted?: (adopted: ReadonlyMap<string, Attachment>, options: { canReplace: boolean }) => void;
}

/**
 * Owns the editor's save transaction and its post-save state. The memo itself is
 * written through the memo mutation hooks, which patch and refresh every query that
 * holds it, so the saved text shows wherever the memo is on the page as soon as the
 * server answers. Saving is identical whether the toolbar or the keyboard triggers it.
 */
export function useMemoSave({
  memoName,
  baseMemo,
  onBaseMemoChange,
  parentMemoName,
  parentSpace,
  defaultSpace,
  spaceTitle,
  defaultVisibility,
  defaultCreateTime,
  discardDraft,
  onConfirm,
  onCancel,
  background = false,
  onBackgroundSaved,
  alreadySaved = false,
  onFilesAdopted,
}: UseMemoSaveOptions): () => Promise<void> {
  const t = useTranslate();
  const queryClient = useQueryClient();
  const { mutateAsync: createMemo } = useCreateMemo();
  const { mutateAsync: updateMemo } = useUpdateMemo(memoName);
  const { markNewMemo } = useNewMemo();
  const { actions, dispatch, getState } = useEditorContext();

  return useCallback(async () => {
    const state = getState();
    const submittedDraft = editorDraftFromState(state);
    if (state.ui.isLoading.saving) return;
    const { valid, reason, detail } = validationService.canSave(state);
    if (!valid) {
      // A background save retries on the next change; telling the user why an invisible
      // save was skipped would only interrupt them mid-thought.
      if (!background) {
        showErrorToast(reason ? t(reason, detail ? { url: detail } : undefined) : t("editor.validation.cannot-save"));
      }
      return;
    }

    // A memo headed for the outbox is checked against the size limits now. The server would
    // refuse it all the same, but only when the queue reaches it.
    const user = getOutboxUser();
    if (user && canQueueMemo() && (!memoName || getPendingMemo(memoName))) {
      const limits = queryClient.getQueryData(userUsageQueryOptions(user).queryKey)?.limits;
      const refusal = findSizeLimitRefusal(
        state.content,
        state.localFiles.map((file) => file.file.size),
        limits,
      );
      if (refusal) {
        showErrorToast(describeQuota(refusal.metric, refusal.limit));
        return;
      }
    }

    dispatch(actions.setLoading("saving", true));

    // Files that finished uploading, keyed by preview URL. If the save fails
    // after they uploaded, they move onto the draft as attachments so that a
    // retry does not upload them again (a refused create would otherwise leak
    // one copy per attempt into the user's storage).
    const uploaded = new Map<string, Attachment>();
    const keepUploadedFiles = () => {
      if (uploaded.size === 0) return;
      const current = getState();
      const moved = current.localFiles.filter((file) => uploaded.has(file.previewUrl));
      if (moved.length === 0) return;
      dispatch(
        actions.setMetadata({
          attachments: mergeUploadedAttachments(
            current.metadata.attachments,
            moved.map((file) => uploaded.get(file.previewUrl) as Attachment),
          ),
        }),
      );
      dispatch(actions.setLocalFiles(current.localFiles.filter((file) => !uploaded.has(file.previewUrl))));
      dispatch(actions.setAttachmentOrder(renameUploadedKeys(current.attachmentOrder, uploaded)));
      onFilesAdopted?.(new Map(moved.map((file) => [file.previewUrl, uploaded.get(file.previewUrl) as Attachment])), { canReplace: true });
    };

    // Files a background save queued in the outbox rather than uploaded. They never fire
    // `onFileUploaded`, so on success they move onto the draft like uploaded files do;
    // otherwise the next save would queue or upload them a second time.
    const queued = new Map<string, Attachment>();
    const adoptQueuedFiles = () => {
      if (queued.size === 0) return;
      const current = getState();
      const moved = current.localFiles.filter((file) => queued.has(file.previewUrl));
      if (moved.length === 0) return;
      dispatch(
        actions.setMetadata({
          attachments: mergeUploadedAttachments(
            current.metadata.attachments,
            moved.map((file) => queued.get(file.previewUrl) as Attachment),
          ),
        }),
      );
      dispatch(actions.setLocalFiles(current.localFiles.filter((file) => !queued.has(file.previewUrl))));
      dispatch(actions.setAttachmentOrder(renameUploadedKeys(current.attachmentOrder, queued)));
      onFilesAdopted?.(new Map(moved.map((file) => [file.previewUrl, queued.get(file.previewUrl) as Attachment])), { canReplace: false });
    };

    const operations: MemoSaveOperations = {
      // The server's current copy, fetched afresh into the detail cache.
      getMemo: async (name) => {
        // A memo still in the outbox is read from there: the server does not have it.
        const pending = getPendingMemo(name);
        if (pending) return pending;
        // Part of the save, so it runs even while queries are paused: a save fails, it never hangs.
        const memo = await queryClient.fetchQuery({ ...memoDetailQueryOptions(name), staleTime: 0, networkMode: "always" });
        if (!memo) throw new ConnectError("memo not found", Code.NotFound);
        return memo;
      },
      updateMemo: (update, updateMask) => updateMemo({ update, updateMask }),
      createMemo: (memo, parent, files) => createMemo({ memo, parent, files }),
      canQueueMemo,
      isQueuedMemo: (name) => Boolean(getPendingMemo(name)),
      updateQueuedMemo: async (update, updateMask, files) => {
        const memo = update.name ? await updateQueuedMemo(extractMemoIdFromName(update.name), update, updateMask, files) : undefined;
        if (!memo) throw new ConnectError("memo not found", Code.NotFound);
        requestOutboxDrain();
        return memo;
      },
    };

    try {
      // A new memo composed on a selected day keeps the day but is stamped with
      // the time of saving, so consecutive memos do not share one createTime.
      const now = new Date();
      const timestamps = memoName
        ? state.timestamps
        : {
            createTime: restampDefaultCreateTime(state.timestamps.createTime, defaultCreateTime, now),
            updateTime: restampDefaultCreateTime(state.timestamps.updateTime, defaultCreateTime, now),
          };
      const result = await memoService.save(
        { ...state, timestamps },
        {
          memoName,
          baseMemo,
          parentMemoName,
          parentSpace,
          space: defaultSpace,
          onFileUploaded: (file, attachment) => {
            uploaded.set(file.previewUrl, attachment);
            if (file.replaces) dispatch(actions.setDrawingMemoUpdate(true));
            keepUploadedFiles();
          },
          onFileQueued: (file, attachment) => {
            queued.set(file.previewUrl, attachment);
          },
        },
        operations,
      );

      if (!result.hasChanges) {
        if (background) return;
        // The text was already written by an auto-save: an explicit save is the commit,
        // not a second edit, so it closes the session like any successful save.
        if (!alreadySaved) {
          showErrorToast(t("editor.no-changes-detected"));
          onCancel?.();
          return;
        }
      }

      if (background) {
        // The session stays open and keeps its draft: the caller re-stamps it with the
        // memo's new update time and follows a newly created memo by name.
        //
        // The editor's timestamps follow the server's copy unless the user changed one while
        // the request was in flight. A stale value would be treated as a custom override by
        // the next save and written back over the newer time.
        const current = getState();
        const timestampPatch: { createTime?: Date; updateTime?: Date } = {};
        if (result.createTime && current.timestamps.createTime?.getTime() === state.timestamps.createTime?.getTime()) {
          timestampPatch.createTime = timestampDate(result.createTime);
        }
        if (result.updateTime && current.timestamps.updateTime?.getTime() === state.timestamps.updateTime?.getTime()) {
          timestampPatch.updateTime = timestampDate(result.updateTime);
        }
        if (timestampPatch.createTime || timestampPatch.updateTime) {
          dispatch(actions.setTimestamps(timestampPatch));
        }
        adoptQueuedFiles();
        onBackgroundSaved?.(result.memoName, result.updateTime, submittedDraft);
        return;
      }

      // A moved memo may leave the feed it was edited in; say where it went.
      if (result.moved) {
        toast.add({ title: t("memo.moved"), type: "success" });
      }

      dispatch(actions.reset());
      if (!memoName && defaultVisibility) {
        dispatch(actions.setMetadata({ visibility: defaultVisibility }));
      }
      // Reset creates a fresh editor state, so restore calendar-derived values
      // for the next memo created without remounting this composer.
      if (!memoName && defaultCreateTime) {
        dispatch(actions.setTimestamps({ createTime: defaultCreateTime, updateTime: defaultCreateTime }));
      }
      // Prevent the autosave unmount flush from restoring the saved draft.
      discardDraft();

      if (!memoName && !parentMemoName) {
        // A time override can put the new memo far down the timeline or
        // outside the current day. Confirm its destination without pinning it.
        const changedTime = state.timestamps.createTime !== defaultCreateTime;
        markNewMemo(changedTime ? null : result.memoName);
        if (changedTime) {
          const date = (timestamps.createTime ?? now).toLocaleString(document.documentElement.lang || undefined, {
            dateStyle: "medium",
            timeStyle: "short",
          });
          toast.add({
            title: getReachability() === "unreachable" ? t("offline.on-device") : t("editor.saved"),
            description: `${spaceTitle || t("common.home")} · ${date}`,
            type: "success",
          });
        }
      } else if (memoName) {
        markNewMemo((currentName) => (currentName === memoName ? null : currentName));
      }
      onConfirm?.(result.memoName);
    } catch (error) {
      keepUploadedFiles();
      if (uploaded.size > 0) {
        // The uploads landed even though the save did not.
        void queryClient.invalidateQueries({ queryKey: attachmentKeys.lists() });
        void queryClient.invalidateQueries({ queryKey: userKeys.stats() });
      }
      if ((error instanceof DrawingSavedError || error instanceof DrawingNotSavedError) && error.base) {
        onBaseMemoChange?.(error.base);
      }
      if (error instanceof DrawingSavedError) {
        dispatch(actions.setDrawingSaveError("editor.drawing.saved-needs-update"));
        showErrorToast(t("editor.drawing.saved-needs-update"));
        return;
      }
      if (error instanceof DrawingNotSavedError) {
        dispatch(actions.setDrawingSaveError("editor.drawing.saved-without-drawing"));
        // The rest of the memo is saved; only the drawing waits for another save.
        console.error(error);
        showErrorToast(t("editor.drawing.saved-without-drawing"));
        return;
      }
      handleError(error, showErrorToast, {
        context: "Failed to save memo",
        fallbackMessage: errorService.getErrorMessage(error),
      });
    } finally {
      dispatch(actions.setLoading("saving", false));
    }
  }, [
    actions,
    alreadySaved,
    background,
    baseMemo,
    onBaseMemoChange,
    createMemo,
    defaultCreateTime,
    defaultSpace,
    defaultVisibility,
    discardDraft,
    dispatch,
    getState,
    markNewMemo,
    memoName,
    onBackgroundSaved,
    onCancel,
    onFilesAdopted,
    onConfirm,
    parentMemoName,
    parentSpace,
    spaceTitle,
    queryClient,
    t,
    updateMemo,
  ]);
}
