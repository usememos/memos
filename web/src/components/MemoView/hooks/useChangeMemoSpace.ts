import { useCallback } from "react";
import { useUpdateMemo } from "@/hooks/useMemoQueries";
import { handleError } from "@/lib/error";
import { showErrorToast, toast } from "@/lib/toast";
import { type Memo, Visibility } from "@/types/proto/api/memo_service_pb";
import { useTranslate } from "@/utils/i18n";

/**
 * Changes a memo's Space directly from its card. Placement and audience stay independent,
 * except where the API requires the destination Space's audience to be named: moving a
 * Members memo names its new Space, and withdrawing one falls back to Private.
 */
export function useChangeMemoSpace(memo: Memo) {
  const t = useTranslate();
  const { mutateAsync: updateMemo, isPending } = useUpdateMemo(memo.name);

  const changeSpace = useCallback(
    async (nextSpace?: string) => {
      const space = nextSpace ?? "";
      if (space === (memo.space ?? "")) return;

      const update: Partial<Memo> = { name: memo.name, space };
      const updateMask = ["space"];
      if (memo.visibility === Visibility.SPACE) {
        update.visibility = nextSpace ? Visibility.SPACE : Visibility.PRIVATE;
        updateMask.push("visibility");
      }

      try {
        await updateMemo({ update, updateMask });
        toast.add({ title: t("memo.moved"), type: "success" });
      } catch (error: unknown) {
        handleError(error, showErrorToast, { context: "Move memo", fallbackMessage: t("common.error-occurred") });
      }
    },
    [memo.name, memo.space, memo.visibility, t, updateMemo],
  );

  return { changeSpace, changing: isPending };
}
