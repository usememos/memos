import type { Timestamp } from "@bufbuild/protobuf/wkt";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Badge } from "@usememos/ui";
import { BellIcon, BellOffIcon } from "lucide-react";
import { REMINDERS_ADDON_ID, useAddonEnabled } from "@/hooks/useAddonQueries";
import i18n from "@/i18n";
import { useTranslate } from "@/utils/i18n";

/**
 * The memo's `!due(...)` time. With the Reminders addon off, the time still shows, quietly, and
 * says no reminder will be sent.
 */
const MemoDueBadge = ({ dueTime }: { dueTime: Timestamp }) => {
  const t = useTranslate();
  const remindersEnabled = useAddonEnabled(REMINDERS_ADDON_ID);
  const due = timestampDate(dueTime);
  const label = due.toLocaleString(i18n.language, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const overdue = due.getTime() < Date.now();
  const title = remindersEnabled
    ? t(overdue ? "reminder.badge-past" : "reminder.badge-upcoming", { time: due.toLocaleString(i18n.language) })
    : t("reminder.badge-disabled", { time: due.toLocaleString(i18n.language) });

  if (!remindersEnabled) {
    return (
      <Badge size="xs" tone="outline" icon={<BellOffIcon />} title={title} className="shrink-0">
        {label}
      </Badge>
    );
  }
  return (
    <Badge size="xs" tone={overdue ? "warning" : "outline"} icon={<BellIcon />} title={title} className="shrink-0">
      {label}
    </Badge>
  );
};

export default MemoDueBadge;
