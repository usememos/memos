import { timestampDate } from "@bufbuild/protobuf/wkt";
import { BellIcon, CheckIcon, TrashIcon, XIcon } from "lucide-react";
import useNavigateTo from "@/hooks/useNavigateTo";
import { useArchiveNotification, useDeleteNotification } from "@/hooks/useUserQueries";
import { handleError } from "@/lib/error";
import { showErrorToast, toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { type UserNotification, UserNotification_Status } from "@/types/proto/api/user_service_pb";
import { useTranslate } from "@/utils/i18n";

interface Props {
  notification: UserNotification;
}

/** A memo's `!due(...)` time came: the Reminders addon sends it to the memo's author. */
function MemoReminderMessage({ notification }: Props) {
  const t = useTranslate();
  const archiveNotification = useArchiveNotification();
  const deleteNotification = useDeleteNotification();
  const navigateTo = useNavigateTo();
  const reminder = notification.payload?.case === "reminder" ? notification.payload.value : undefined;
  const isUnread = notification.status === UserNotification_Status.UNREAD;

  const handleArchive = async (silence = false) => {
    try {
      await archiveNotification.mutateAsync(notification.name);
      if (!silence) toast.add({ title: t("message.archived-successfully"), type: "success" });
    } catch (error) {
      handleError(error, showErrorToast, { context: "Archive notification" });
    }
  };

  const handleDelete = async () => {
    try {
      await deleteNotification.mutateAsync(notification.name);
      toast.add({ title: t("message.deleted-successfully"), type: "success" });
    } catch (error) {
      handleError(error, showErrorToast, { context: "Delete notification" });
    }
  };

  const action = isUnread ? (
    <button
      type="button"
      onClick={() => handleArchive()}
      className="p-1.5 hover:bg-mu-primary/10 rounded-mu-lg opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
      title={t("common.archive")}
    >
      <CheckIcon className="mu-icon text-mu-text-secondary hover:text-mu-primary" />
    </button>
  ) : (
    <button
      type="button"
      onClick={handleDelete}
      className="p-1.5 hover:bg-mu-danger-soft rounded-mu-lg opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
      title={t("common.delete")}
    >
      <TrashIcon className="mu-icon text-mu-text-secondary hover:text-mu-danger" />
    </button>
  );

  if (!reminder) {
    return (
      <div className="w-full px-5 py-4 border-b border-mu-line/60 last:border-b-0 group">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-mu-danger-soft flex items-center justify-center shrink-0">
              <XIcon className="mu-icon text-mu-danger" />
            </div>
            <span className="mu-label text-mu-danger/80">{t("inbox.failed-to-load")}</span>
          </div>
          {action}
        </div>
      </div>
    );
  }

  const due = reminder.dueTime ? timestampDate(reminder.dueTime) : undefined;
  const handleNavigate = async () => {
    navigateTo(`/${reminder.memo}`);
    if (isUnread) await handleArchive(true);
  };

  return (
    <div
      className={cn(
        "w-full px-5 py-4 border-b border-mu-line/60 last:border-b-0 group relative",
        isUnread ? "bg-mu-primary/[0.03] hover:bg-mu-primary/[0.05]" : "hover:bg-mu-hover",
      )}
    >
      {isUnread && <div className="absolute left-0 top-0 bottom-0 w-0.5 bg-mu-primary" />}
      <div className="flex items-start gap-3">
        <div
          className={cn(
            "w-10 h-10 rounded-full flex items-center justify-center shrink-0",
            isUnread ? "bg-mu-primary text-mu-on-primary" : "bg-mu-well text-mu-text-secondary",
          )}
        >
          <BellIcon className="mu-icon" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-3 mb-1">
            <div className="flex items-center gap-1.5 flex-wrap min-w-0">
              <span className="mu-label text-mu-text">{t("inbox.reminder-title")}</span>
              {due && (
                <span className="mu-caption text-mu-text-secondary">
                  {t("inbox.reminder-due", {
                    time: due.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
                  })}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1 shrink-0">{action}</div>
          </div>
          <button
            type="button"
            onClick={handleNavigate}
            className="w-full p-2 text-left sm:p-3 rounded-mu-lg bg-mu-well/50 hover:bg-mu-hover cursor-pointer border border-mu-edge mu-focus focus-visible:border-mu-focus"
          >
            <p className="mu-body text-mu-text line-clamp-2">
              {reminder.memoSnippet || <span className="italic text-mu-text-secondary">{t("inbox.empty-memo")}</span>}
            </p>
          </button>
        </div>
      </div>
    </div>
  );
}

export default MemoReminderMessage;
