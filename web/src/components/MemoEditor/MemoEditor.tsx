import { type ReactNode, Suspense, useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useCanManageMemo } from "@/hooks/useCanManageMemo";
import useCurrentUser from "@/hooks/useCurrentUser";
import { getDevicePreferences } from "@/hooks/useDevicePreferences";
import { useMemoByName, useMemoRecord, useUpdateMemo } from "@/hooks/useMemoQueries";
import type { MemoSuggestion } from "@/lib/memo-suggestions";
import { cn } from "@/lib/utils";
import { State } from "@/types/proto/api/common_pb";
import type { Location, Memo } from "@/types/proto/api/memo_service_pb";
import { lazyWithReload } from "@/utils/lazy";
import { repeatTaskToggles } from "@/utils/markdown-task-actions";
import { convertVisibilityFromString } from "@/utils/memo";
import { draftKeyFor, type MemoEditIdentity, migrateLegacyDraft } from "./edit/draftKey";
import { useBlobUrls } from "./edit/hooks/useBlobUrls";
import { canChooseSpaceFor, defaultVisibilityFor, initialEditorState } from "./edit/initialState";
import { cacheService } from "./edit/services/cacheService";
import { EditorProvider } from "./edit/state";
import { MemoContentView } from "./view/MemoContentView";

// The editing session is the composer's chrome, uploads, audio and menus: loaded when a
// memo is first edited or composed, so a page of memos does not carry it. Once loaded it
// renders at once, with no suspense, so a host that preloaded it opens without a gap.
type EditSessionComponent = typeof import("./edit/EditSession").EditSession;
let loadedEditSession: EditSessionComponent | undefined;
const loadEditSession = () =>
  import("./edit/EditSession").then((module) => {
    loadedEditSession = module.EditSession;
    return { default: module.EditSession };
  });
const LazyEditSession = lazyWithReload(loadEditSession);

/** Loads the editing session's code ahead of time, for a host that is about to open an editor. */
export const preloadMemoEditing = (): Promise<void> =>
  loadEditSession().then(
    () => undefined,
    () => undefined,
  );

export interface MemoEditorViewProps {
  mode?: "view";
  /** The memo's resource name, such as `memos/abc`. */
  name: string;
  /** The card renders collapsed, so in-memo anchor links open the detail page instead of scrolling. */
  compact?: boolean;
  /** Collection page that rendered the memo, preserved when an inline link opens its detail page. */
  parentPage?: string;
  className?: string;
  contentClassName?: string;
  onClick?: (event: React.MouseEvent) => void;
  onDoubleClick?: (event: React.MouseEvent) => void;
}

/** What a new memo or comment starts from. */
export interface MemoDraftSeed {
  /**
   * The memo this draft comments on. A comment has no scope or timestamps of its own; it
   * starts with its parent's audience, and one shared with a Space is filed in the parent's.
   */
  parent?: string;
  /**
   * Where a new memo is composed, such as `home`, `global`, `calendar:<date>` or
   * `map:<key>`. Each scope keeps its own draft, per Space.
   */
  scope?: string;
  /** Fixes the new memo's Space; the Space chooser is then off, and the memo starts shared with the Space's members. */
  space?: string;
  /** Seeds the location once; a restored draft wins. */
  location?: Location;
  /**
   * Seeds `createTime` and `updateTime` and shows the timestamp popover. Followed live
   * while the draft is open, for a calendar whose selected day changes.
   */
  createTime?: Date;
}

export interface MemoEditingProps {
  /** A callback can decide whether focus is still appropriate after the draft is restored. */
  autoFocus?: boolean | (() => boolean);
  placeholder?: string;
  /** Context-derived suggestions for a new top-level memo. */
  suggestions?: readonly MemoSuggestion[];
  className?: string;
  /** Inside a card that is the frame already: no background, border or padding of its own outside focus mode. */
  frameless?: boolean;
  /** Leads the timestamp row, before the time: the card's creator while it edits in place. */
  timestampLead?: ReactNode;
  /**
   * Marks the instance as hosted: a host (the global composer dialog) presents the
   * editor in the focus-mode layout and owns that frame. The editor mounts straight
   * into focus mode and exits by calling this to dismiss the host.
   */
  onFocusModeExit?: () => void;
  /** Reports inline focus-mode changes, for a host whose layout must let the editor take the viewport. */
  onFocusModeChange?: (isFocusMode: boolean) => void;
  onConfirm?: (memoName: string) => void;
  /** Offers Cancel; without it the session has no way out but saving, as the Home composer. */
  onCancel?: () => void;
  /** Reports a save or an unfinished voice recording, so a host can keep itself open until it is done. */
  onSavingChange?: (isSaving: boolean) => void;
}

/** Editing an existing memo by name. */
export interface MemoEditorEditProps extends MemoEditingProps {
  mode: "edit";
  name: string;
}

/** Composing a new memo or comment. */
export interface MemoEditorDraftProps extends MemoEditingProps {
  mode?: "edit";
  draft: MemoDraftSeed;
}

export type MemoEditorProps = MemoEditorViewProps | MemoEditorEditProps | MemoEditorDraftProps;

/**
 * A memo, shown or edited. In view mode it reads the memo by name from whatever query
 * already holds it (a list, a comment page, a detail) and shows it read-only; a viewer
 * who can edit its content ticks its task items, and each tick is saved through the memo
 * mutation, so every copy of the memo on the page follows at once. An archived memo's
 * tasks cannot be ticked until it is restored. In edit mode, for an
 * existing memo by name or a new memo from a draft seed, it owns the draft store,
 * initialized once from the memo or the persisted draft, and renders the editing
 * session over it. The parent owns the mode and hears back through `onConfirm` and
 * `onCancel`.
 */
export const MemoEditor = (props: MemoEditorProps) => {
  if ("draft" in props) return <MemoEditorDraft {...props} />;
  if (props.mode === "edit") return <MemoEditorEdit {...props} />;
  return <MemoEditorView {...props} />;
};

const MemoEditorView = ({ name, compact, parentPage, className, contentClassName, onClick, onDoubleClick }: MemoEditorViewProps) => {
  const { data: memo } = useMemoByName(name);
  const currentUser = useCurrentUser();
  const canManage = useCanManageMemo(memo, currentUser);
  const { mutate: updateMemo } = useUpdateMemo(name);
  if (!memo) return null;

  const handleTaskToggle = (content: string) =>
    updateMemo({
      update: { name, content },
      updateMask: ["content", "update_time"],
      editContent: (current) => repeatTaskToggles(memo.content, content, current),
    });

  return (
    <MemoContentView
      memoName={name}
      content={memo.content}
      attachments={memo.attachments}
      parentPage={parentPage}
      compact={compact}
      onTaskToggle={canManage && memo.state !== State.ARCHIVED ? handleTaskToggle : undefined}
      className={className}
      contentClassName={contentClassName}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    />
  );
};

const MemoEditorEdit = ({ name, ...editing }: MemoEditorEditProps) => {
  const { data: memo } = useMemoByName(name);
  // A card keeps its own reading surface until the session mounts.
  const fallback = editing.frameless ? null : <MemoEditorView name={name} className={editing.className} />;
  if (!memo) return fallback;
  const identity: MemoEditIdentity = { kind: "edit", name };
  return (
    <Suspense fallback={fallback}>
      <EditingSession key={draftKeyFor(identity)} identity={identity} memo={memo} {...editing} />
    </Suspense>
  );
};

const MemoEditorDraft = ({ draft, ...editing }: MemoEditorDraftProps) => {
  const identity: MemoEditIdentity = draft.parent
    ? { kind: "comment", parent: draft.parent }
    : { kind: "new", scope: draft.scope ?? "default", space: draft.space };
  // While the session's code loads, a still of the empty composer: the same frame, the
  // placeholder line and the toolbar's height, so the page below does not move when the
  // session takes its place.
  const fallback =
    editing.frameless || editing.onFocusModeExit ? null : (
      <div
        aria-hidden
        className={cn("flex w-full flex-col gap-2 rounded-mu-lg border border-mu-line/70 bg-mu-surface px-4 py-3", editing.className)}
      >
        <div className="w-full text-base leading-6 text-mu-text-secondary">{editing.placeholder ?? " "}</div>
        <div className="h-9 w-full" />
      </div>
    );
  return (
    <Suspense fallback={fallback}>
      {draft.parent ? (
        <CommentEditingSession key={draftKeyFor(identity)} identity={identity} parentMemoName={draft.parent} {...editing} />
      ) : (
        <EditingSession
          key={draftKeyFor(identity)}
          identity={identity}
          defaultSpace={draft.space}
          defaultLocation={draft.location}
          defaultCreateTime={draft.createTime}
          {...editing}
        />
      )}
    </Suspense>
  );
};

/** A comment's session over its parent as any query holds it: the comment starts from the parent's audience and Space. */
const CommentEditingSession = ({ parentMemoName, ...session }: EditingSessionProps & { parentMemoName: string }) => {
  const parentMemo = useMemoRecord(parentMemoName) ?? undefined;
  return <EditingSession parentMemoName={parentMemoName} parentMemo={parentMemo} {...session} />;
};

interface EditingSessionProps extends MemoEditingProps {
  identity: MemoEditIdentity;
  memo?: Parameters<typeof initialEditorState>[0]["memo"];
  parentMemoName?: string;
  /** The parent of a new comment, when a query holds it. */
  parentMemo?: Pick<Memo, "visibility" | "space">;
  defaultSpace?: string;
  defaultLocation?: Location;
  defaultCreateTime?: Date;
}

/**
 * One session over one identity. A restored draft can be given up for the memo as it is
 * now: the draft is dropped and the session starts again, which a new key does.
 */
const EditingSession = (props: EditingSessionProps) => {
  const currentUser = useCurrentUser();
  // Read the device default once. Replacing a restored draft keeps the current view.
  const [{ generation, initialFocusMode }, setSession] = useState(() => ({
    generation: 0,
    initialFocusMode: Boolean(props.onFocusModeExit || (props.memo && !props.memo.parent && getDevicePreferences().editInFocusMode)),
  }));
  const draftKey = cacheService.key(currentUser?.name ?? "", draftKeyFor(props.identity));
  const useCurrentMemo = (isFocusMode: boolean) => {
    setSession({ generation: generation + 1, initialFocusMode: isFocusMode });
  };
  return (
    <EditingSessionBody
      key={`${draftKey}:${generation}`}
      {...props}
      draftKey={draftKey}
      initialFocusMode={initialFocusMode}
      onUseCurrentMemo={props.memo ? useCurrentMemo : undefined}
    />
  );
};

/** The draft store is created once per mount, so a new identity or a restart is a new key. */
const EditingSessionBody = ({
  identity,
  memo,
  parentMemoName,
  parentMemo,
  defaultSpace,
  defaultLocation,
  defaultCreateTime,
  draftKey,
  initialFocusMode,
  onUseCurrentMemo,
  ...editing
}: EditingSessionProps & { draftKey: string; initialFocusMode: boolean; onUseCurrentMemo?: (isFocusMode: boolean) => void }) => {
  const currentUser = useCurrentUser();
  const { userGeneralSetting } = useAuth();
  const username = currentUser?.name ?? "";
  const defaultVisibility = defaultVisibilityFor({
    userDefault: userGeneralSetting?.memoVisibility ? convertVisibilityFromString(userGeneralSetting.memoVisibility) : undefined,
    space: defaultSpace,
    parent: parentMemo,
  });
  const { createBlobUrl } = useBlobUrls();
  const [options] = useState(() => {
    if (typeof indexedDB === "undefined") void migrateLegacyDraft(username, identity);
    return {
      username,
      identity,
      memo,
      draftKey,
      initialFocusMode,
      defaultVisibility,
      defaultCreateTime,
      defaultLocation,
      canChooseSpace: canChooseSpaceFor({ memo, currentUser, parentMemoName, defaultSpace }),
    };
  });
  // Restoring a draft is asynchronous. Filters may rebuild an equivalent
  // Date while it loads. Preserve the seed identity for the whole selected
  // day, so only an explicit choice in the picker fixes a time of day.
  const [calendarDay, setCalendarDay] = useState(options.defaultCreateTime);
  if (calendarDay?.toDateString() !== defaultCreateTime?.toDateString()) setCalendarDay(defaultCreateTime);
  const [initialState, setInitialState] = useState(() => (typeof indexedDB === "undefined" ? initialEditorState(options) : undefined));
  useEffect(() => {
    if (typeof indexedDB === "undefined") return;
    let active = true;
    // Start the editor only once the files are ready. A late restore must never replace new typing.
    void migrateLegacyDraft(options.username, options.identity)
      .then(() => cacheService.restore(draftKey, (file) => (active ? createBlobUrl(file) : "")))
      .then((draft) => {
        if (active) setInitialState(initialEditorState({ ...options, draft }));
      });
    return () => {
      active = false;
    };
  }, [createBlobUrl, draftKey, options]);
  if (!initialState) return null;
  const EditSession = loadedEditSession ?? LazyEditSession;
  return (
    <EditorProvider initialEditorState={initialState}>
      <EditSession
        memo={memo}
        initialMemo={options.memo}
        parentMemoName={parentMemoName}
        parentSpace={parentMemo?.space}
        defaultSpace={defaultSpace}
        defaultVisibility={defaultVisibility}
        defaultCreateTime={calendarDay}
        draftKey={draftKey}
        onUseCurrentMemo={onUseCurrentMemo}
        {...editing}
      />
    </EditorProvider>
  );
};
