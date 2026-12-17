import { Button, Popover, popoverClasses } from "@usememos/ui";
import { CircleAlertIcon, CircleArrowUpIcon, CloudOffIcon, CloudUploadIcon, type LucideIcon, RotateCwIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import MemoSnippet from "@/components/MemoSnippet";
import OutboxDiscardDialog from "@/components/OutboxDiscardDialog";
import RelativeTime from "@/components/RelativeTime";
import { useAppSidebar } from "@/contexts/AppSidebarContext";
import { useUpdateReady } from "@/hooks/useAppUpdate";
import { type SyncStatus as Status, useOutboxActions, useSyncStatus } from "@/hooks/useOutbox";
import i18n from "@/i18n";
import type { OutboxItem } from "@/lib/offline/outbox";
import { canRetryUnchanged, syncFailureSentence } from "@/lib/offline/outbox-drain";
import { applyUpdate } from "@/lib/offline/register-sw";
import { cn } from "@/lib/utils";
import { useTranslate } from "@/utils/i18n";
import { SIDEBAR_ROW_CLASSES, SIDEBAR_ROW_ICON_CLASSES, SIDEBAR_ROW_SLOT_CLASSES, sidebarRowStateClasses } from "./SidebarRow";
import { measureSidebarPanelWidth } from "./sidebar-layout";

/**
 * A memo that has waited this long is called out with the day it was written. Safari deletes
 * a site's storage after seven days without a visit, so a memo waiting this long is at risk.
 */
const STALE_AFTER_MS = 3 * 24 * 60 * 60 * 1000;

/** The first line of a memo, or its first file's name, to tell waiting memos apart in a list. */
const excerptOf = (item: OutboxItem) =>
  item.memo.content
    .split("\n")
    .find((line) => line.trim().length > 0)
    ?.trim() ||
  item.memo.attachments[0]?.filename ||
  "";

/** What the status says, in the words every surface shares. */
function useStatusWords(status: Status) {
  const t = useTranslate();
  const waiting = status.waiting > 0 ? t("offline.status-waiting", { count: status.waiting }) : undefined;
  const failed = status.failed > 0 ? t("offline.status-failed", { count: status.failed }) : undefined;
  if (status.kind === "offline") {
    // A memo that could not sync needs the user and one that waits does not, so with both
    // behind the row it is the first that is named.
    return { icon: CloudOffIcon, label: t("offline.status-offline"), detail: failed ?? waiting, attention: Boolean(failed) };
  }
  if (status.kind === "failed") return { icon: CircleAlertIcon, label: failed as string, detail: waiting, attention: true };
  return { icon: CloudUploadIcon, label: waiting as string, detail: undefined, attention: false };
}

interface ListProps {
  status: Status;
  onNavigate: () => void;
}

interface RowProps {
  item: OutboxItem;
  onNavigate: () => void;
  onDiscard: (id: string) => void;
}

/** One memo in the list: what it is, its reason or its age, and what can be done with it here. */
const SyncRow = ({ item, onNavigate, onDiscard }: RowProps) => {
  const t = useTranslate();
  const { retry } = useOutboxActions();
  const failed = item.record.state === "rejected";
  const stale = Date.now() - item.record.createdAt > STALE_AFTER_MS;

  return (
    <li className="flex items-center gap-1 border-t border-mu-line/70 py-1.5 first:border-t-0">
      {/* A comment is read on the memo it is on; a memo has its own page even before it syncs. */}
      <Link
        to={`/${item.memo.parent || item.memo.name}`}
        onClick={onNavigate}
        className="flex min-w-0 flex-1 flex-col rounded-mu-sm border border-transparent mu-focus focus-visible:border-mu-focus"
      >
        <span className="truncate mu-body text-mu-text">
          <MemoSnippet memo={item.memo}>{excerptOf(item)}</MemoSnippet>
        </span>
        {failed ? (
          // The reason is the point of the row, so it wraps and is never cut off.
          <span className="mu-caption text-mu-danger">{syncFailureSentence(item, t("offline.sync-failed-unknown"))}</span>
        ) : (
          <span className="truncate mu-caption text-mu-text-secondary">
            {stale ? (
              t("offline.waiting-since", { date: new Date(item.record.createdAt).toLocaleDateString(i18n.language) })
            ) : (
              <RelativeTime date={new Date(item.record.createdAt)} />
            )}
          </span>
        )}
      </Link>
      {failed && canRetryUnchanged(item.record.lastError) && (
        <Button
          variant="ghost"
          size="sm"
          icon={<RotateCwIcon />}
          aria-label={t("common.retry")}
          onClick={() => void retry(item.record.id)}
        />
      )}
      <Button variant="ghost" size="sm" icon={<Trash2Icon />} aria-label={t("offline.discard")} onClick={() => onDiscard(item.record.id)} />
    </li>
  );
};

/**
 * What is saved only on this device, in two groups. The memos that could not sync come first
 * with their reasons, because they need the user; the ones that are only waiting follow, and
 * sync by themselves.
 */
const SyncList = ({ status, onNavigate }: ListProps) => {
  const t = useTranslate();
  const { syncNow } = useOutboxActions();
  const [discarding, setDiscarding] = useState<string>();
  const offline = status.kind === "offline";
  const failed = status.items.filter((item) => item.record.state === "rejected");
  const waiting = status.items.filter((item) => item.record.state !== "rejected");
  const rows = (items: OutboxItem[]) => (
    <ul className="flex flex-col">
      {items.map((item) => (
        <SyncRow key={item.record.id} item={item} onNavigate={onNavigate} onDiscard={setDiscarding} />
      ))}
    </ul>
  );

  return (
    <>
      {failed.length > 0 && (
        <>
          <Popover.Title>{t("offline.sync-failed")}</Popover.Title>
          {rows(failed)}
        </>
      )}
      {waiting.length > 0 && (
        <>
          {failed.length > 0 ? (
            // The popup is named by its first heading; this one only starts the second group.
            <h2 className={cn(popoverClasses().title, "mt-1 border-t border-mu-line/70")}>{t("offline.waiting-title")}</h2>
          ) : (
            <Popover.Title>{t("offline.waiting-title")}</Popover.Title>
          )}
          {offline && <Popover.Description>{t("offline.waiting-description")}</Popover.Description>}
          {rows(waiting)}
          {/* Offline there is nothing to press: the memos sync by themselves when the server answers. */}
          {!offline && (
            <div className="flex justify-end">
              <Button size="sm" onClick={syncNow}>
                {t("offline.sync-now")}
              </Button>
            </div>
          )}
        </>
      )}
      {discarding && <OutboxDiscardDialog id={discarding} open onOpenChange={(open) => !open && setDiscarding(undefined)} />}
    </>
  );
};

/**
 * Whether a status has a list behind it, closing `open` when it stops having one. Without
 * that, a list left open as its last memo synced would open by itself for the next one.
 */
function useListBehind(status: Status, setOpen: (open: boolean) => void): boolean {
  const hasList = status.items.length > 0;
  useEffect(() => {
    if (!hasList) setOpen(false);
  }, [hasList, setOpen]);
  return hasList;
}

/**
 * Says a status aloud when it changes. The row that shows it is a button, which is not
 * announced on change, and a memo can stop syncing while the user is typing elsewhere.
 */
const Announcement = ({ children }: { children: string }) => (
  <span role="status" className="mu-visually-hidden">
    {children}
  </span>
);

const StatusIcon = ({ icon: Icon, attention, className }: { icon: LucideIcon; attention: boolean; className: string }) => (
  <Icon aria-hidden="true" className={cn(className, attention && "text-mu-danger")} />
);

/**
 * The sidebar's status row, above the account row: shown only while the app is offline or a
 * memo is waiting or could not sync, and saying which in words. With memos behind it, the
 * row opens the list of them.
 */
export const SidebarSyncStatus = () => {
  const status = useSyncStatus();
  const { setMobileOpen } = useAppSidebar();
  const words = useStatusWords(status);
  const rowRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState<number>();
  const hasList = useListBehind(status, setOpen);

  if (status.kind === "synced") return null;

  const content = (
    <>
      <span className={SIDEBAR_ROW_SLOT_CLASSES}>
        <StatusIcon icon={words.icon} attention={status.kind === "failed"} className={SIDEBAR_ROW_ICON_CLASSES} />
      </span>
      <span className={cn("min-w-0 flex-1 truncate text-start", status.kind === "failed" && "text-mu-text")}>{words.label}</span>
      {words.detail && (
        <span className={cn("shrink-0 pe-1.5 mu-caption", words.attention ? "text-mu-danger" : "text-mu-text-secondary")}>
          {words.detail}
        </span>
      )}
    </>
  );

  // Offline with nothing behind it is only a fact, not a control.
  if (!hasList) {
    return (
      <div role="status" data-sync-status={status.kind} className={cn(SIDEBAR_ROW_CLASSES, "mb-0.5 text-mu-text-secondary")}>
        {content}
      </div>
    );
  }

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) setWidth(measureSidebarPanelWidth(rowRef.current));
  };

  return (
    <>
      <Announcement>{[words.label, words.detail].filter(Boolean).join(", ")}</Announcement>
      <Popover.Root open={open} onOpenChange={handleOpenChange}>
        <Popover.Trigger
          ref={rowRef}
          data-sync-status={status.kind}
          className={cn(SIDEBAR_ROW_CLASSES, "mb-0.5", sidebarRowStateClasses(open ? "current" : "idle"))}
        >
          {content}
        </Popover.Trigger>
        <Popover.Popup
          side="top"
          align="start"
          positionMethod="fixed"
          className="mu-compact w-[min(15rem,calc(100vw-1rem))] max-h-[calc(100dvh-6rem)] overflow-y-auto"
          style={width ? { width: `${width}px` } : undefined}
        >
          <SyncList
            status={status}
            onNavigate={() => {
              setOpen(false);
              setMobileOpen(false);
            }}
          />
        </Popover.Popup>
      </Popover.Root>
    </>
  );
};

const HEADER_STATUS_CLASSES = "ms-auto flex h-9 min-w-0 shrink items-center gap-1.5 rounded-mu-md px-2 mu-label-sm";
const HEADER_STATUS_CONTROL_CLASSES =
  "border border-transparent transition-colors hover:bg-mu-hover/65 mu-focus focus-visible:border-mu-focus";

/**
 * Says that the app itself was updated on the server and offers the reload that switches to
 * it. A row, not a toast: it stays until the reload without covering anything, and the page
 * never reloads by itself, because that would interrupt an open editor.
 */
export const SidebarUpdateNotice = () => {
  const t = useTranslate();
  const ready = useUpdateReady();

  if (!ready) return null;

  return (
    <button
      type="button"
      data-app-update
      onClick={applyUpdate}
      className={cn(SIDEBAR_ROW_CLASSES, "mb-0.5", sidebarRowStateClasses("idle"))}
    >
      <span className={SIDEBAR_ROW_SLOT_CLASSES}>
        <CircleArrowUpIcon aria-hidden="true" className={SIDEBAR_ROW_ICON_CLASSES} />
      </span>
      <span className="min-w-0 flex-1 truncate text-start">{t("offline.update-ready")}</span>
      {/* The row is the button; this names what pressing it does. */}
      <span className="shrink-0 pe-1.5 mu-caption text-mu-text">{t("offline.reload")}</span>
    </button>
  );
};

/** The same offer in the phone header. There is room for one phrase, so it is the action. */
const HeaderUpdateNotice = () => {
  const t = useTranslate();
  const ready = useUpdateReady();

  if (!ready) return null;

  return (
    <button
      type="button"
      data-app-update
      onClick={applyUpdate}
      className={cn(HEADER_STATUS_CLASSES, HEADER_STATUS_CONTROL_CLASSES, "text-mu-text-secondary")}
    >
      <CircleArrowUpIcon aria-hidden="true" className="mu-icon-sm shrink-0" />
      <span className="truncate">{t("offline.reload-to-update")}</span>
    </button>
  );
};

/**
 * The same status in the phone header, where the sidebar is a closed drawer and its status
 * row is out of sight.
 */
export const HeaderSyncStatus = () => {
  const t = useTranslate();
  const status = useSyncStatus();
  const words = useStatusWords(status);
  const [open, setOpen] = useState(false);
  const hasList = useListBehind(status, setOpen);

  // With nothing to say about syncing, the one slot goes to a waiting update.
  if (status.kind === "synced") return <HeaderUpdateNotice />;

  // The header is narrow: the label, then what is behind it. A memo that could not sync is
  // named before the ones that wait, which get their short form.
  const behind =
    status.failed > 0
      ? t("offline.status-failed", { count: status.failed })
      : status.waiting > 0
        ? t("offline.status-waiting-short", { count: status.waiting })
        : undefined;
  const failedOnly = status.kind === "failed";
  const classes = cn(HEADER_STATUS_CLASSES, failedOnly ? "text-mu-text" : "text-mu-text-secondary");
  const content = (
    <>
      <StatusIcon icon={words.icon} attention={failedOnly} className="mu-icon-sm shrink-0" />
      <span className="truncate">
        {status.kind === "offline" ? (
          <>
            {words.label}
            {behind && <span className={cn(status.failed > 0 && "text-mu-danger")}>{` · ${behind}`}</span>}
          </>
        ) : (
          (behind ?? words.label)
        )}
      </span>
    </>
  );

  if (!hasList) {
    return (
      <div role="status" data-sync-status={status.kind} className={classes}>
        {content}
      </div>
    );
  }

  return (
    <>
      <Announcement>{status.kind === "offline" && behind ? `${words.label}, ${behind}` : (behind ?? words.label)}</Announcement>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger data-sync-status={status.kind} className={cn(classes, HEADER_STATUS_CONTROL_CLASSES)}>
          {content}
        </Popover.Trigger>
        <Popover.Popup
          side="bottom"
          align="end"
          className="mu-compact w-[min(18rem,calc(100vw-1rem))] max-h-[calc(100dvh-5rem)] overflow-y-auto"
        >
          <SyncList status={status} onNavigate={() => setOpen(false)} />
        </Popover.Popup>
      </Popover.Root>
    </>
  );
};
