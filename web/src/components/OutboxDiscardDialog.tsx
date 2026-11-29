import ConfirmDialog from "@/components/ConfirmDialog";
import { useOutboxActions } from "@/hooks/useOutbox";
import { useTranslate } from "@/utils/i18n";

interface Props {
  /** The ID of the unsent memo to discard. */
  id: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Confirms discarding a memo that was never sent. Unlike deleting a saved memo, nothing
 * exists on the server to recover it from, so the dialog says so.
 */
const OutboxDiscardDialog = ({ id, open, onOpenChange }: Props) => {
  const t = useTranslate();
  const { discard } = useOutboxActions();

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("offline.discard-title")}
      description={t("offline.discard-description")}
      confirmLabel={t("offline.discard")}
      cancelLabel={t("common.cancel")}
      confirmVariant="danger"
      onConfirm={() => discard(id)}
    />
  );
};

export default OutboxDiscardDialog;
