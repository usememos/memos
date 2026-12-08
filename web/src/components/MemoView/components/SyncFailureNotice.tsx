import type { OutboxItem } from "@/lib/offline/outbox";
import { syncFailureSentence } from "@/lib/offline/outbox-drain";
import { useTranslate } from "@/utils/i18n";

/**
 * Why a memo could not sync, and what to do about it, on the card itself: a tooltip cannot be
 * opened by touch, and this is the one state that needs the user.
 */
const SyncFailureNotice = ({ item }: { item: OutboxItem }) => {
  const t = useTranslate();
  if (item.record.state !== "rejected") return null;
  return (
    <p role="status" className="w-full rounded-mu-md bg-mu-danger-soft px-3 py-2 mu-caption text-mu-text">
      {syncFailureSentence(item, t("offline.sync-failed-unknown"))} {t("offline.sync-failed-hint")}
    </p>
  );
};

export default SyncFailureNotice;
