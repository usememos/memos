import { Badge, Button, buttonClasses, Popover, Tooltip } from "@usememos/ui";
import { CircleAlertIcon, CloudOffIcon, CloudUploadIcon, PencilLineIcon, RotateCwIcon, SmilePlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import BlurToggle from "@/components/BlurToggle";
import OutboxDiscardDialog from "@/components/OutboxDiscardDialog";
import { useMemoSelection } from "@/components/PagedMemoList/MemoSelectionContext";
import RelativeTime from "@/components/RelativeTime";
import { useNewMemo } from "@/contexts/NewMemoContext";
import { useSpaceByName } from "@/contexts/SpaceContext";
import { useOutboxActions, useShowsAsWaiting } from "@/hooks/useOutbox";
import { useReachability } from "@/hooks/useReachability";
import i18n from "@/i18n";
import type { OutboxItem } from "@/lib/offline/outbox";
import { canRetryUnchanged } from "@/lib/offline/outbox-drain";
import { cn } from "@/lib/utils";
import { getCreatorHomePath } from "@/router/routes";
import { Visibility } from "@/types/proto/api/memo_service_pb";
import type { User } from "@/types/proto/api/user_service_pb";
import { useTranslate } from "@/utils/i18n";
import { getVisibilityOption } from "@/utils/memo";
import { isCreatorOrInstanceAdmin } from "@/utils/user";
import MemoActionMenu from "../../MemoActionMenu";
import { ReactionSelector } from "../../MemoReactionListView";
import UserAvatar from "../../UserAvatar";
import VisibilityIcon from "../../VisibilityIcon";
import { MEMO_TIME_CONTROL_CLASSES } from "../constants";
import { useMemoViewContext, useMemoViewDerived } from "../MemoViewContext";
import { createMemoNavigationState, isMemoDetailPath } from "../navigation";
import type { MemoHeaderProps } from "../types";
import MemoSpaceBadge from "./MemoSpaceBadge";
import MemoSpaceSelector from "./MemoSpaceSelector";

/** The card's trailing actions are the package's 24px ghost squares (`sm`), whether or not they are package buttons. */
const MEMO_HEADER_ACTION_CLASSES = buttonClasses({ variant: "ghost", size: "sm", iconOnly: true });

const MemoHeader: React.FC<MemoHeaderProps> = ({ cardRef, timeDisplay = "relative", showCreator, showVisibility, showSpace }) => {
  const t = useTranslate();

  const { memo, creator, currentUser, parentPage, isArchived, readonly, pending, isEditing } = useMemoViewContext();
  const selection = useMemoSelection();
  const location = useLocation();
  const { createTime, updateTime, displayTime: memoDisplayTime, isDisplayingUpdatedTime, relativeTimeFormat } = useMemoViewDerived();
  const { newMemoName } = useNewMemo();

  const timeValue = isArchived ? (
    memoDisplayTime?.toLocaleString(i18n.language)
  ) : timeDisplay === "time" ? (
    memoDisplayTime?.toLocaleTimeString(i18n.language, { hour: "numeric", minute: "2-digit" })
  ) : (
    <RelativeTime date={memoDisplayTime} format={relativeTimeFormat} />
  );
  const displayTime = isDisplayingUpdatedTime ? (
    <>
      {t("common.last-updated-at")} {timeValue}
    </>
  ) : (
    timeValue
  );
  const timeTooltip = {
    createdAt: createTime ? `${t("common.created-at")}: ${createTime.toLocaleString(i18n.language)}` : undefined,
    updatedAt:
      updateTime && (!createTime || updateTime.getTime() !== createTime.getTime())
        ? `${t("common.last-updated-at")}: ${updateTime.toLocaleString(i18n.language)}`
        : undefined,
  };
  const canChangeSpace = Boolean(
    showSpace &&
      !isEditing &&
      !isArchived &&
      !readonly &&
      !pending &&
      !memo.parent &&
      currentUser &&
      isCreatorOrInstanceAdmin(memo, currentUser),
  );
  // The card's Space is the control that changes it while selection mode is off;
  // otherwise it stays the read-only pill beside the timestamp.
  const showsSpaceSelector = canChangeSpace && !selection?.selecting;
  const spaceMetadata = showSpace && memo.space && !showsSpaceSelector ? <MemoSpaceBadge spaceName={memo.space} /> : null;
  const showsCreator = Boolean(showCreator && creator);
  const isNew = memo.name === newMemoName;

  // While the card edits in place, the session's timestamp row is the header: the body
  // hands it the identity (`CreatorDisplay`) to lead with, and the time, visibility and
  // Space show once, in their editable form. Reacting or opening the action menu makes no
  // sense mid-edit, and the "new" mark is for finding the memo in the list, not for the
  // person editing it.
  if (isEditing) return null;

  return (
    // A fixed 24px row, the height of its action squares, so the card's top edge never
    // moves with what the header happens to show.
    <div className="flex h-6 w-full items-center justify-between gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {/* The time stays visible while the creator and Space badge can shrink and truncate. */}
        <div data-slot="memo-header-meta" className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          {showsCreator && creator && <CreatorDisplay creator={creator} />}
          <TimeDisplay
            displayTime={displayTime}
            timeTooltip={timeTooltip}
            memoName={memo.name}
            parentPage={parentPage}
            isCurrentPage={isMemoDetailPath(location.pathname, memo.name)}
          />
          {spaceMetadata}
        </div>
        {pending ? <SyncMark item={pending} /> : isNew && <NewBadge />}
      </div>

      {pending ? (
        <PendingActions item={pending} />
      ) : (
        <SavedActions cardRef={cardRef} showVisibility={showVisibility} showSpaceSelector={showsSpaceSelector} />
      )}
    </div>
  );
};

/** The trailing actions of a memo the server has: react, see its audience, and the action menu. */
const SavedActions = ({
  cardRef,
  showVisibility,
  showSpaceSelector,
}: Pick<MemoHeaderProps, "cardRef" | "showVisibility"> & { showSpaceSelector: boolean }) => {
  const t = useTranslate();
  const { memo, currentUser, isArchived, parentPage, readonly, openEditor, blur } = useMemoViewContext();
  const selection = useMemoSelection();
  const visibilityOption = getVisibilityOption(memo.visibility);
  const spaceTitle = useSpaceByName(memo.space)?.title.trim();
  const unreachable = useReachability() === "unreachable";

  const showAudience = showVisibility && memo.visibility !== Visibility.PRIVATE;
  if (selection?.selecting) {
    return showAudience ? <VisibilityIcon visibility={memo.visibility} className="me-8 text-mu-text-secondary" /> : null;
  }

  return (
    <div data-slot="memo-header-actions" className="flex shrink-0 select-none flex-row items-center justify-end gap-1">
      {/* Reacting needs the server. Offline the control is left out: greyed on every card it
            read as pressed, and the status row already says why. */}
      {currentUser && !isArchived && !unreachable && (
        // On desktop the picker's trigger shows only while the card is engaged or the picker is open.
        <span className="flex sm:hidden sm:group-hover:flex sm:group-focus-within:flex sm:has-[[data-popup-open]]:flex">
          <ReactionSelector memo={memo} trigger={<Button variant="ghost" size="sm" icon={<SmilePlusIcon />} />} />
        </span>
      )}

      <BlurToggle blur={blur} />
      {showAudience && (
        // The audience is information, not an action: a hover card that a click or tap also opens.
        <Popover.Root>
          <Popover.Trigger
            openOnHover
            delay={300}
            aria-label={visibilityOption && t(visibilityOption.labelKey)}
            className={MEMO_HEADER_ACTION_CLASSES}
          >
            <VisibilityIcon visibility={memo.visibility} className="text-current" />
          </Popover.Trigger>
          {visibilityOption && (
            <Popover.Popup align="end" variant="list" className="w-56">
              <Popover.Title>{t(visibilityOption.labelKey)}</Popover.Title>
              {(!visibilityOption.requiresSpace || spaceTitle) && (
                <Popover.Description>{t(visibilityOption.descriptionKey, { space: spaceTitle })}</Popover.Description>
              )}
            </Popover.Popup>
          )}
        </Popover.Root>
      )}

      {showSpaceSelector && currentUser && <MemoSpaceSelector memo={memo} user={currentUser} />}

      <MemoActionMenu
        cardRef={cardRef}
        memo={memo}
        parentPage={parentPage}
        readonly={readonly}
        onEdit={openEditor}
        onSelect={!selection?.busy && selection?.eligible.has(memo.name) ? () => selection.toggle(memo.name) : undefined}
      />
    </div>
  );
};

/**
 * Marks a memo that is saved only on this device. One that is waiting gets a small icon, and
 * the words on hover, focus or tap: the status row already says how many are waiting, so the
 * card only has to say which. One the server did not accept needs the user, so it says so in
 * words and in the danger tone; its reason is on the card, under the header.
 */
const SyncMark = ({ item }: { item: OutboxItem }) => {
  const t = useTranslate();
  const unreachable = useReachability() === "unreachable";
  const showsAsWaiting = useShowsAsWaiting(item);

  if (item.record.state === "rejected") {
    return (
      <span data-sync-state="failed" className="flex shrink-0 items-center gap-1 mu-caption text-mu-danger">
        <CircleAlertIcon aria-hidden="true" className="mu-icon-xs shrink-0" />
        {t("offline.sync-failed")}
      </span>
    );
  }
  // A memo saved while the server answers passes through in a moment, and is not marked.
  if (!showsAsWaiting) return null;
  const Icon = unreachable ? CloudOffIcon : CloudUploadIcon;
  return (
    <Popover.Root>
      <Popover.Trigger
        openOnHover
        delay={300}
        data-sync-state="waiting"
        aria-label={t("offline.on-device")}
        className={cn(MEMO_HEADER_ACTION_CLASSES, "shrink-0")}
      >
        <Icon aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Popup align="start" variant="list" className="w-56">
        <Popover.Title>{t("offline.on-device")}</Popover.Title>
        <Popover.Description>{t("offline.on-device-description")}</Popover.Description>
      </Popover.Popup>
    </Popover.Root>
  );
};

/** What can be done with a memo the server does not have: edit it, send it again once refused, or discard it. */
const PendingActions = ({ item }: { item: OutboxItem }) => {
  const t = useTranslate();
  const { openEditor, blur } = useMemoViewContext();
  const { retry } = useOutboxActions();
  const [discardOpen, setDiscardOpen] = useState(false);

  return (
    <div data-slot="memo-header-actions" className="flex shrink-0 select-none flex-row items-center justify-end gap-1">
      <BlurToggle blur={blur} />
      {/* Trying again unchanged only helps when the server never gave a clear answer. */}
      {item.record.state === "rejected" && canRetryUnchanged(item.record.lastError) && (
        <Tooltip.Root>
          <Tooltip.Trigger
            render={
              <Button
                variant="ghost"
                size="sm"
                icon={<RotateCwIcon />}
                aria-label={t("common.retry")}
                onClick={() => void retry(item.record.id)}
              />
            }
          />
          <Tooltip.Popup>{t("common.retry")}</Tooltip.Popup>
        </Tooltip.Root>
      )}
      <Tooltip.Root>
        <Tooltip.Trigger
          render={<Button variant="ghost" size="sm" icon={<PencilLineIcon />} aria-label={t("common.edit")} onClick={openEditor} />}
        />
        <Tooltip.Popup>{t("common.edit")}</Tooltip.Popup>
      </Tooltip.Root>
      <Tooltip.Root>
        <Tooltip.Trigger
          render={
            <Button
              variant="ghost"
              size="sm"
              icon={<Trash2Icon />}
              aria-label={t("offline.discard")}
              onClick={() => setDiscardOpen(true)}
            />
          }
        />
        <Tooltip.Popup>{t("offline.discard")}</Tooltip.Popup>
      </Tooltip.Root>
      <OutboxDiscardDialog id={item.record.id} open={discardOpen} onOpenChange={setDiscardOpen} />
    </div>
  );
};

const NewBadge = () => {
  const t = useTranslate();
  return (
    <Badge size="xs" tone="primary" className="shrink-0">
      {t("memo.new-badge")}
    </Badge>
  );
};

/**
 * The author on one line with the time: a 20px avatar in a 20px slot, then the name in
 * medium 13px foreground ink. It is the identity, so it carries the weight; the time after
 * it is muted, after a separator. The editing session leads its timestamp row with it, so
 * the card's header reads the same mid-edit.
 */
export const CreatorDisplay: React.FC<{ creator: User }> = ({ creator }) => (
  <>
    <Link
      className={cn(
        "flex min-w-0 shrink items-center gap-1.5 rounded-mu-sm mu-label-sm text-mu-text transition-colors hover:text-mu-text/80",
        "border border-transparent mu-focus focus-visible:border-mu-focus",
      )}
      to={getCreatorHomePath(creator.username)}
      viewTransition
    >
      <span className="flex size-5 shrink-0 items-center justify-center">
        <UserAvatar className="size-5" avatarUrl={creator.avatarUrl} name={creator.displayName || creator.username} />
      </span>
      <span className="min-w-0 truncate">{creator.displayName || creator.username}</span>
    </Link>
    <span aria-hidden="true" className="shrink-0 text-mu-text-secondary/40">
      ·
    </span>
  </>
);

interface TimeTooltipContent {
  createdAt?: string;
  updatedAt?: string;
}

const TimeTooltip = ({ children, content }: { children: React.ReactElement; content: TimeTooltipContent }) => (
  <Tooltip.Root>
    <Tooltip.Trigger render={children} />
    <Tooltip.Popup align="start">
      {/* Lines wrap inside the popup's max width; long locale strings must not overflow it. */}
      <span className="flex flex-col gap-0.5 text-left">
        {content.createdAt && <span>{content.createdAt}</span>}
        {content.updatedAt && <span>{content.updatedAt}</span>}
      </span>
    </Tooltip.Popup>
  </Tooltip.Root>
);

interface TimeDisplayProps {
  displayTime: React.ReactNode;
  timeTooltip: TimeTooltipContent;
  memoName: string;
  parentPage: string;
  /** On the memo's own page the permalink would lead nowhere, so the time is plain text. */
  isCurrentPage: boolean;
}

/** The timestamp is the memo's permalink: a real link, so it previews its URL and opens in a new tab. */
const TimeDisplay: React.FC<TimeDisplayProps> = ({ displayTime, timeTooltip, memoName, parentPage, isCurrentPage }) => (
  <TimeTooltip content={timeTooltip}>
    {isCurrentPage ? (
      <span className="shrink-0 whitespace-nowrap mu-caption text-mu-text-secondary select-none">{displayTime}</span>
    ) : (
      <Link
        className={cn(MEMO_TIME_CONTROL_CLASSES, "underline-offset-2 hover:underline")}
        to={`/${memoName}`}
        state={createMemoNavigationState(parentPage)}
        viewTransition
      >
        {displayTime}
      </Link>
    )}
  </TimeTooltip>
);

export default MemoHeader;
