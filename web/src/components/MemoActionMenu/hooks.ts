import { useQueryClient } from "@tanstack/react-query";
import copy from "copy-to-clipboard";
import { useCallback } from "react";
import { useLocation } from "react-router-dom";
import { useInstance } from "@/contexts/InstanceContext";
import { memoKeys, useDeleteMemo, useUpdateMemo } from "@/hooks/useMemoQueries";
import useNavigateTo from "@/hooks/useNavigateTo";
import { userKeys } from "@/hooks/useUserQueries";
import { setSpaceHiddenFromHome } from "@/lib/device-preferences";
import { handleError } from "@/lib/error";
import { extractMemoIdFromName } from "@/lib/resource-names";
import { showErrorToast, toast } from "@/lib/toast";
import { ROUTES } from "@/router/routes";
import { State } from "@/types/proto/api/common_pb";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import type { Space } from "@/types/proto/api/space_service_pb";
import { useTranslate } from "@/utils/i18n";
import { checkAllTasks, uncheckAllTasks } from "@/utils/markdown-task-actions";
import { isMemoDetailPath } from "../MemoView/navigation";

interface UseMemoActionHandlersOptions {
  memo: Memo;
  parentPage?: string;
  onEdit?: () => void;
  setDeleteDialogOpen: (open: boolean) => void;
}

export const useMemoActionHandlers = ({ memo, parentPage, onEdit, setDeleteDialogOpen }: UseMemoActionHandlersOptions) => {
  const t = useTranslate();
  const location = useLocation();
  const navigateTo = useNavigateTo();
  const queryClient = useQueryClient();
  const { profile } = useInstance();
  const { mutateAsync: updateMemo } = useUpdateMemo(memo.name);
  const { mutateAsync: deleteMemo } = useDeleteMemo();
  const isInMemoDetailPage = isMemoDetailPath(location.pathname, memo.name);

  const memoUpdatedCallback = useCallback(() => {
    // Invalidate user stats to trigger refetch
    queryClient.invalidateQueries({ queryKey: userKeys.stats() });
  }, [queryClient]);

  const updateMemoContent = useCallback(
    async (editContent: (content: string) => string, context: string) => {
      const nextContent = editContent(memo.content);
      if (nextContent === memo.content) {
        return;
      }

      try {
        await updateMemo({
          update: {
            name: memo.name,
            content: nextContent,
          },
          updateMask: ["content", "update_time"],
          editContent,
        });
        toast.add({ title: t("memo.task-actions.updated"), type: "success" });
      } catch (error: unknown) {
        handleError(error, showErrorToast, {
          context,
          fallbackMessage: t("common.error-occurred"),
        });
      }
    },
    [memo.content, memo.name, t, updateMemo],
  );

  const handleTogglePinMemoBtnClick = useCallback(async () => {
    try {
      await updateMemo({
        update: {
          name: memo.name,
          pinned: !memo.pinned,
        },
        updateMask: ["pinned"],
      });
    } catch {
      // do nothing
    }
  }, [memo.name, memo.pinned, updateMemo]);

  const handleEditMemoClick = useCallback(() => {
    onEdit?.();
  }, [onEdit]);

  const handleToggleMemoStatusClick = useCallback(async () => {
    const isArchiving = memo.state !== State.ARCHIVED;
    const state = memo.state === State.ARCHIVED ? State.NORMAL : State.ARCHIVED;
    const message = memo.state === State.ARCHIVED ? t("message.restored-successfully") : t("message.archived-successfully");

    try {
      await updateMemo({
        update: {
          name: memo.name,
          state,
        },
        updateMask: ["state"],
      });
      toast.add({ title: message, type: "success" });
    } catch (error: unknown) {
      handleError(error, showErrorToast, {
        context: `${isArchiving ? "Archive" : "Restore"} memo`,
        fallbackMessage: t("common.error-occurred"),
      });
      return;
    }

    if (isInMemoDetailPage) {
      navigateTo(memo.state === State.ARCHIVED ? ROUTES.HOME : ROUTES.ARCHIVED);
    }
    memoUpdatedCallback();
  }, [memo.name, memo.state, t, isInMemoDetailPage, navigateTo, memoUpdatedCallback, updateMemo]);

  const handleSpaceHomeAction = useCallback(
    (space: Space, hide: boolean) => {
      setSpaceHiddenFromHome(space.name, hide);
      // One message per Space, so an earlier "hidden" never stays beside a newer "shown".
      const id = `space-home:${space.name}`;
      toast.close(id);
      toast.add({
        id,
        title: t(hide ? "memo.space-hidden-from-home" : "memo.space-shown-on-home", { space: space.title }),
        type: "success",
        timeout: 8000,
        actionProps: {
          children: t("memo.batch.undo"),
          onClick: () => {
            setSpaceHiddenFromHome(space.name, !hide);
            toast.close(id);
          },
        },
      });
    },
    [t],
  );

  const handleCopyLink = useCallback(() => {
    let host = profile.instanceUrl;
    if (host === "") {
      host = window.location.origin;
    }
    // A comment's link lands on the comment inside its parent memo, as the comment previews do.
    const path = memo.parent ? `${memo.parent}#${extractMemoIdFromName(memo.name)}` : memo.name;
    copy(`${host}/${path}`);
    toast.add({ title: t("message.succeed-copy-link"), type: "success" });
  }, [memo.name, memo.parent, t, profile.instanceUrl]);

  const handleCopyContent = useCallback(() => {
    copy(memo.content);
    toast.add({ title: t("message.succeed-copy-content"), type: "success" });
  }, [memo.content, t]);

  const handleCheckAllTaskListItemsClick = useCallback(async () => {
    await updateMemoContent(checkAllTasks, "Check memo task list items");
  }, [updateMemoContent]);

  const handleUncheckAllTaskListItemsClick = useCallback(async () => {
    await updateMemoContent(uncheckAllTasks, "Uncheck memo task list items");
  }, [updateMemoContent]);

  const handleDeleteMemoClick = useCallback(() => {
    setDeleteDialogOpen(true);
  }, [setDeleteDialogOpen]);

  const confirmDeleteMemo = useCallback(async () => {
    try {
      await deleteMemo(memo.name);
    } catch (error: unknown) {
      handleError(error, showErrorToast, { context: "Delete memo", fallbackMessage: t("common.error-occurred") });
      return;
    }
    toast.add({ title: t("message.deleted-successfully"), type: "success" });
    if (memo.parent) {
      queryClient.invalidateQueries({ queryKey: memoKeys.comments(memo.parent) });
      queryClient.invalidateQueries({ queryKey: memoKeys.detail(memo.parent) });
    }
    if (isInMemoDetailPage) {
      navigateTo(parentPage || ROUTES.HOME);
    }
    memoUpdatedCallback();
  }, [memo.name, memo.parent, t, isInMemoDetailPage, parentPage, navigateTo, memoUpdatedCallback, deleteMemo, queryClient]);

  return {
    isInMemoDetailPage,
    handleTogglePinMemoBtnClick,
    handleEditMemoClick,
    handleToggleMemoStatusClick,
    handleSpaceHomeAction,
    handleCopyLink,
    handleCopyContent,
    handleCheckAllTaskListItemsClick,
    handleUncheckAllTaskListItemsClick,
    handleDeleteMemoClick,
    confirmDeleteMemo,
  };
};
