import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Button } from "@usememos/ui";
import { sortBy } from "lodash-es";
import { CheckCheckIcon, TriangleAlertIcon } from "lucide-react";
import InboxRow from "@/components/Inbox/InboxRow";
import MemoCommentRow from "@/components/Inbox/MemoCommentRow";
import MemoMentionRow from "@/components/Inbox/MemoMentionRow";
import SpaceInvitationRow from "@/components/Inbox/SpaceInvitationRow";
import Placeholder from "@/components/Placeholder";
import { useAppSidebar } from "@/contexts/AppSidebarContext";
import { useArchiveNotifications, useNotifications } from "@/hooks/useUserQueries";
import { handleError } from "@/lib/error";
import { showErrorToast } from "@/lib/toast";
import { type UserNotification, UserNotification_Status } from "@/types/proto/api/user_service_pb";
import { useTranslate } from "@/utils/i18n";

const NotificationRow = ({ notification }: { notification: UserNotification }) => {
  const t = useTranslate();
  const { payload } = notification;
  if (payload.case === "memoComment") return <MemoCommentRow notification={notification} payload={payload.value} />;
  if (payload.case === "memoMention") return <MemoMentionRow notification={notification} payload={payload.value} />;
  if (payload.case === "spaceInvitation" && payload.value.space) {
    return <SpaceInvitationRow notification={notification} payload={payload.value} space={payload.value.space} />;
  }
  // The thing it was about is gone or unknown to this version; the row can still be deleted.
  return <InboxRow notification={notification} icon={TriangleAlertIcon} headline={t("inbox.failed-to-load")} />;
};

const Inboxes = () => {
  const t = useTranslate();
  const { inboxFilter: filter } = useAppSidebar();
  const { data: fetchedNotifications = [], isPending, isError, isFetching, refetch } = useNotifications();
  const archiveNotifications = useArchiveNotifications();

  const allNotifications = sortBy(fetchedNotifications, (notification) => {
    return -(notification.createTime ? timestampDate(notification.createTime).getTime() : 0);
  });
  const unread = allNotifications.filter((notification) => notification.status === UserNotification_Status.UNREAD);
  const notifications =
    filter === "unread"
      ? unread
      : filter === "archived"
        ? allNotifications.filter((notification) => notification.status === UserNotification_Status.ARCHIVED)
        : allNotifications;

  const markAllRead = () => {
    archiveNotifications
      .mutateAsync(unread.map((notification) => notification.name))
      .catch((error) => handleError(error, showErrorToast, { context: "Mark notifications as read" }));
  };

  return (
    <section className="min-h-full w-full px-5 pb-10 pt-3 sm:px-6 md:pt-6" aria-busy={isPending}>
      <div className="mx-auto w-full max-w-2xl">
        <div className="mb-2 flex min-h-8 items-center justify-between gap-3">
          <h1 className="mu-heading text-mu-text">{t("common.inbox")}</h1>
          <div className="-me-2 flex shrink-0">
            <Button
              variant="ghost"
              size="sm"
              icon={<CheckCheckIcon />}
              disabled={unread.length === 0}
              loading={archiveNotifications.isPending}
              onClick={markAllRead}
            >
              {t("inbox.mark-all-read")}
            </Button>
          </div>
        </div>

        {isPending ? null : isError && notifications.length === 0 ? (
          <div className="py-10 text-center">
            <p role="alert" className="mu-body text-mu-text-secondary">
              {t("common.error-occurred")}
            </p>
            <Button variant="neutral" className="mt-4" disabled={isFetching} onClick={() => void refetch({ cancelRefetch: false })}>
              {t("common.retry")}
            </Button>
          </div>
        ) : notifications.length === 0 ? (
          <Placeholder
            scene="inbox"
            message={filter === "unread" ? t("inbox.no-unread") : filter === "archived" ? t("inbox.no-read") : t("inbox.no-notifications")}
          />
        ) : (
          <ul className="-mx-5 flex flex-col sm:-ms-5 sm:-me-3 sm:gap-0.5">
            {notifications.map((notification) => (
              <NotificationRow key={notification.name} notification={notification} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
};

export default Inboxes;
