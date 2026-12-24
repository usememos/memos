import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Button, Menu, Tooltip } from "@usememos/ui";
import { CheckIcon, EllipsisIcon, type LucideIcon, Trash2Icon } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { Link } from "react-router-dom";
import RelativeTime from "@/components/RelativeTime";
import UserAvatar from "@/components/UserAvatar";
import { useArchiveNotification, useDeleteNotification } from "@/hooks/useUserQueries";
import { handleError } from "@/lib/error";
import { showErrorToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { type UserNotification, UserNotification_Status } from "@/types/proto/api/user_service_pb";
import { type Translations, useTranslate } from "@/utils/i18n";

const senderName = (notification: UserNotification) => notification.senderUser?.displayName || notification.senderUser?.username || "";

// Private-use characters mark where an element goes; no memo, name or translation holds them.
const PLACEHOLDER = /\uE000(\w+)\uE001/;
const placeholder = (name: string) => `\uE000${name}\uE001`;

interface InboxSentenceProps {
  /** A complete sentence with `{{user}}` and, where it names one, `{{memo}}` or `{{space}}`. */
  message: Translations;
  notification: UserNotification;
  memo?: ReactNode;
  space?: ReactNode;
}

/**
 * The row's headline: who did what to which thing. The sentence is translated whole and its
 * placeholders are filled with elements, so each language keeps its own word order.
 */
export const InboxSentence = ({ message, notification, memo, space }: InboxSentenceProps) => {
  const t = useTranslate();
  const emphasis = "text-mu-text-secondary group-data-unread/row:text-mu-text";
  const parts: Record<string, ReactNode> = {
    // People's own words keep their own direction inside a sentence of the interface's.
    user: <bdi className={cn("mu-label", emphasis)}>{senderName(notification)}</bdi>,
    memo: <bdi className={emphasis}>{memo}</bdi>,
    space: <bdi className={emphasis}>{space}</bdi>,
  };
  const sentence = t(message, { user: placeholder("user"), memo: placeholder("memo"), space: placeholder("space") });
  return sentence.split(PLACEHOLDER).map((piece, index) => (index % 2 === 1 ? <Fragment key={piece}>{parts[piece]}</Fragment> : piece));
};

interface InboxRowProps {
  notification: UserNotification;
  /** The kind of notification, drawn as a small mark on the sender's avatar. */
  icon: LucideIcon;
  /** One sentence, usually an `InboxSentence`. */
  headline: ReactNode;
  /** The text the notification is about: a comment, a memo, a space's description. */
  body?: ReactNode;
  /** Draws the body as secondary text even while unread, for a line that isn't someone's words. */
  quiet?: boolean;
  /** Controls under the text for a notification that asks for a decision. */
  actions?: ReactNode;
  /** Where opening the row goes. A row with neither `to` nor `onOpen` opens nothing. */
  to?: string;
  /** Opens a thing that has no address of its own. */
  onOpen?: () => void;
}

/**
 * One notification. Opening it marks it as read; "Mark as read" and "Delete" sit in its menu,
 * which takes the time's place on hover and keyboard focus and is always shown on touch screens.
 */
const InboxRow = ({ notification, icon: Icon, headline, body, quiet, actions, to, onOpen }: InboxRowProps) => {
  const t = useTranslate();
  const archiveNotification = useArchiveNotification();
  const deleteNotification = useDeleteNotification();
  const isUnread = notification.status === UserNotification_Status.UNREAD;
  const opens = Boolean(to || onOpen);
  const sender = notification.senderUser;

  // Failures are caught on the promise, not in a per-call `onError`: opening a row unmounts it,
  // and React Query drops per-call callbacks once their component is gone.
  const markRead = () => {
    archiveNotification
      .mutateAsync(notification.name)
      .catch((error) => handleError(error, showErrorToast, { context: "Mark notification as read" }));
  };

  const remove = () => {
    deleteNotification
      .mutateAsync(notification.name)
      .catch((error) => handleError(error, showErrorToast, { context: "Delete notification" }));
  };

  const open = () => {
    onOpen?.();
    if (isUnread) markRead();
  };

  // The headline is the row's link, stretched over the row; the controls after it sit above that.
  const stretched = "outline-none after:absolute after:inset-0 after:content-['']";

  return (
    <li
      data-unread={isUnread ? "" : undefined}
      className={cn(
        "group/row relative grid grid-cols-[2rem_minmax(0,1fr)_auto] gap-x-3 border border-transparent px-[19px] py-[11px] sm:rounded-mu-lg sm:py-[9px] sm:pe-[11px]",
        "has-[[data-inbox-open]:focus-visible]:border-mu-focus has-[[data-popup-open]]:bg-mu-hover",
        opens && "hover:bg-mu-hover active:bg-mu-hover",
      )}
    >
      {isUnread && (
        <span className="absolute start-1.5 top-6 size-1.5 rounded-full bg-mu-primary sm:top-[22px]">
          <span className="mu-visually-hidden">{t("inbox.unread")}</span>
        </span>
      )}

      <div className="relative size-8">
        <UserAvatar avatarUrl={sender?.avatarUrl} name={senderName(notification)} />
        <span
          aria-hidden="true"
          className={cn(
            "absolute -end-1.5 -bottom-1.5 grid size-5 place-items-center rounded-full border-2 border-mu-canvas bg-mu-well text-mu-text-secondary",
            "group-has-[[data-popup-open]]/row:border-mu-hover",
            opens && "group-hover/row:border-mu-hover group-active/row:border-mu-hover",
          )}
        >
          <Icon className="mu-icon-xs" />
        </span>
      </div>

      <div className="min-w-0">
        <p className="line-clamp-2 mu-body text-mu-text-secondary sm:line-clamp-1">
          {to ? (
            <Link to={to} viewTransition data-inbox-open="" className={stretched} onClick={open}>
              {headline}
            </Link>
          ) : onOpen ? (
            <button type="button" data-inbox-open="" className={cn(stretched, "cursor-pointer text-start")} onClick={open}>
              {headline}
            </button>
          ) : (
            headline
          )}
        </p>
        {body && (
          <p className={cn("mt-0.5 line-clamp-2 mu-body text-mu-text-secondary", !quiet && "group-data-unread/row:text-mu-text")}>
            <bdi>{body}</bdi>
          </p>
        )}
        {actions && <div className="relative mt-2.5 mb-0.5 flex flex-wrap gap-2">{actions}</div>}
      </div>

      <div className="relative flex h-5 min-w-6 items-center justify-end gap-0.5">
        <span
          className={cn(
            "mu-caption leading-5 whitespace-nowrap text-mu-text-secondary tabular-nums",
            "group-hover/row:invisible group-has-[:focus-visible]/row:invisible group-has-[[data-popup-open]]/row:invisible [@media(hover:none)]:visible!",
          )}
        >
          {notification.createTime && <RelativeTime date={timestampDate(notification.createTime)} formatStyle="narrow" />}
        </span>
        <span
          className={cn(
            "-me-1.5 flex [@media(hover:hover)]:absolute [@media(hover:hover)]:-end-1.5 [@media(hover:hover)]:-top-0.5",
            "[@media(hover:hover)]:me-0 [@media(hover:hover)]:opacity-0",
            "group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 group-has-[[data-popup-open]]/row:opacity-100",
          )}
        >
          <Menu.Root modal={false}>
            <Tooltip.Root>
              <Tooltip.Trigger
                render={
                  <Menu.Trigger
                    render={
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`${t("common.more")}: ${senderName(notification)}`}
                        icon={<EllipsisIcon />}
                      />
                    }
                  />
                }
              />
              <Tooltip.Popup>{t("common.more")}</Tooltip.Popup>
            </Tooltip.Root>
            <Menu.Popup align="end">
              {isUnread && (
                <Menu.Item icon={<CheckIcon />} onClick={markRead}>
                  {t("inbox.mark-read")}
                </Menu.Item>
              )}
              <Menu.Item icon={<Trash2Icon />} danger onClick={remove}>
                {t("common.delete")}
              </Menu.Item>
            </Menu.Popup>
          </Menu.Root>
        </span>
      </div>
    </li>
  );
};

export default InboxRow;
