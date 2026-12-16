import { CheckIcon } from "lucide-react";
import {
  forwardRef,
  memo,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation } from "react-router-dom";
import { useColumnGridUntrapped } from "@/components/ColumnGrid/ColumnGridContext";
import { SelectedMemoNamesContext, useMemoSelection } from "@/components/PagedMemoList/MemoSelectionContext";
import { useAuth } from "@/contexts/AuthContext";
import { useResolvedUser } from "@/contexts/MentionResolutionContext";
import { useCanManageMemo } from "@/hooks/useCanManageMemo";
import useCurrentUser from "@/hooks/useCurrentUser";
import { usePendingMemo } from "@/hooks/useOutbox";
import { getMemoLabel } from "@/lib/memo-label";
import { isMemoBlurred } from "@/lib/tag";
import { cn } from "@/lib/utils";
import { State } from "@/types/proto/api/common_pb";
import { useTranslate } from "@/utils/i18n";
import { lazyWithReload } from "@/utils/lazy";
import { isCreatorOrInstanceAdmin } from "@/utils/user";
import { MemoBody, MemoCommentListView, MemoHeader, MemoParentStripView, SyncFailureNotice } from "./components";
import MemoPinnedMark from "./components/MemoPinnedMark";
import { MEMO_CARD_BASE_CLASSES } from "./constants";
import { useImagePreview } from "./hooks";
import { MemoViewContext, useMemoViewContext } from "./MemoViewContext";
import { isMemoDetailPath, resolveMemoParentPage, showsParentStrip } from "./navigation";
import type { MemoViewHandle, MemoViewProps } from "./types";

const MemoShareImageDialog = lazyWithReload(() => import("../MemoActionMenu/MemoShareImageDialog"));
const PreviewImageDialog = lazyWithReload(() => import("../PreviewImageDialog"));

const MemoView = forwardRef<MemoViewHandle, MemoViewProps>((props, ref) => {
  const {
    memo: memoData,
    className,
    parentPage: parentPageProp,
    compact,
    timeDisplay,
    showCreator,
    showVisibility,
    showPinned,
    showSpace,
  } = props;
  const cardRef = useRef<HTMLElement>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [initialEditHeight, setInitialEditHeight] = useState<number>();
  const [cardWidth, setCardWidth] = useState(0);

  const currentUser = useCurrentUser();
  const { userTagsSetting } = useAuth();
  const creator = useResolvedUser(memoData.creator, { enabled: Boolean(showCreator || props.shareImageDialogOpen) });
  const isArchived = memoData.state === State.ARCHIVED;
  // The outbox offers a local edit by its own action while the memo is waiting.
  const pending = usePendingMemo(memoData.name);
  const readonly = !useCanManageMemo(pending ? undefined : memoData, currentUser);
  const canOpenEditor = !readonly || Boolean(pending);
  const isEditing = editorOpen && canOpenEditor;
  const selection = useMemoSelection();
  const selecting = selection?.selecting;
  const setEditing = selection?.setEditing;
  useLayoutEffect(() => {
    if (!isEditing || !setEditing) return;
    setEditing(memoData.name, true);
    return () => setEditing(memoData.name, false);
  }, [isEditing, memoData.name, setEditing]);
  const location = useLocation();
  const parentPage = resolveMemoParentPage({
    explicitParentPage: parentPageProp,
    pathname: location.pathname,
    search: location.search,
    memoName: memoData.name,
  });

  // Blur content when any tag has blur_content enabled in the current user's tag settings.
  // The detail page controls the reveal so the sidebar outline can follow it.
  const [localShowBlurredContent, setLocalShowBlurredContent] = useState(false);
  const blurControlled = props.showBlurredContent !== undefined;
  const showBlurredContent = props.showBlurredContent ?? localShowBlurredContent;
  const onShowBlurredContentChange = props.onShowBlurredContentChange;
  const blurred = isMemoBlurred(memoData, userTagsSetting);
  const toggleBlurVisibility = useCallback(() => {
    const next = !showBlurredContent;
    if (!blurControlled) {
      setLocalShowBlurredContent(next);
    }
    onShowBlurredContentChange?.(next);
  }, [blurControlled, onShowBlurredContentChange, showBlurredContent]);

  const { previewState, openPreview, setPreviewOpen } = useImagePreview();

  const focusMountedEditor = useCallback(() => {
    const editorRoot = cardRef.current?.querySelector<HTMLElement>('.memo-editor-root[contenteditable="true"]');
    const fallbackInput = cardRef.current?.querySelector<HTMLElement>("textarea, input");
    (editorRoot ?? fallbackInput)?.focus();
  }, []);

  // The body edits in place: the card, its header and its frame stay, and the memo's
  // own editing session takes the body's place until it saves or cancels.
  const openEditor = useCallback(() => {
    if (!canOpenEditor || selecting) return;
    if (isEditing) {
      focusMountedEditor();
      return;
    }
    // A session that starts in focus mode has no inline editor height for its placeholder yet.
    setInitialEditHeight(cardRef.current?.getBoundingClientRect().height);
    setEditorOpen(true);
  }, [canOpenEditor, focusMountedEditor, isEditing, selecting]);
  const closeEditor = useCallback(() => setEditorOpen(false), []);

  // The grid keys tiles by memo name (see getMemoKey), so the focused editor
  // identifies its own tile by name and untraps it for the duration.
  const { setUntrappedKey, clearUntrappedKey } = useColumnGridUntrapped();
  const handleFocusModeChange = useCallback(
    (isFocusMode: boolean) => {
      if (isFocusMode) {
        setUntrappedKey(memoData.name);
      } else {
        setInitialEditHeight(undefined);
        clearUntrappedKey(memoData.name);
      }
    },
    [memoData.name, setUntrappedKey, clearUntrappedKey],
  );
  // Release the slot when the editor closes or this card unmounts. Both calls
  // are ownership-scoped, so mounting cards never clobber another card's slot.
  useEffect(() => {
    if (!isEditing) {
      clearUntrappedKey(memoData.name);
    }
  }, [isEditing, memoData.name, clearUntrappedKey]);
  useEffect(() => () => clearUntrappedKey(memoData.name), [memoData.name, clearUntrappedKey]);

  useImperativeHandle(ref, () => ({ openEditor }), [openEditor]);

  const isInMemoDetailPage = isMemoDetailPath(location.pathname, memoData.name);
  const showParentStrip = showsParentStrip(location.pathname, memoData);
  // A card carries one strip at most: above it for what it comments on, or below it for its comments.
  const showCommentPreview = !isInMemoDetailPage && !showParentStrip && memoData.commentCount > 0;
  const hasStrip = showParentStrip || showCommentPreview;

  // The card width is only needed by the share-image dialog. Keep feed cards
  // free of a permanent ResizeObserver and measure only while that dialog is open.
  useLayoutEffect(() => {
    if (!props.shareImageDialogOpen) {
      return;
    }

    const card = cardRef.current;
    if (!card) {
      return;
    }

    const updateWidth = (nextWidth?: number) => {
      const width = Math.round(nextWidth ?? card.getBoundingClientRect().width);
      setCardWidth((prev) => (prev === width ? prev : width));
    };

    updateWidth();

    if (typeof ResizeObserver === "undefined") {
      const handleResize = () => updateWidth();
      window.addEventListener("resize", handleResize);
      return () => window.removeEventListener("resize", handleResize);
    }

    const resizeObserver = new ResizeObserver((entries) => {
      updateWidth(entries[0]?.contentRect.width);
    });

    resizeObserver.observe(card);
    return () => resizeObserver.disconnect();
  }, [props.shareImageDialogOpen]);

  const contextValue = useMemo(
    () => ({
      memo: memoData,
      creator,
      currentUser,
      parentPage,
      cardWidth,
      isArchived,
      readonly,
      pending,
      showBlurredContent,
      blurred,
      isEditing,
      openEditor,
      closeEditor,
      onEditorFocusModeChange: handleFocusModeChange,
      toggleBlurVisibility,
      openPreview,
    }),
    [
      memoData,
      creator,
      currentUser,
      parentPage,
      cardWidth,
      isArchived,
      readonly,
      pending,
      showBlurredContent,
      blurred,
      isEditing,
      openEditor,
      closeEditor,
      handleFocusModeChange,
      toggleBlurVisibility,
      openPreview,
    ],
  );

  const article = (
    <article
      className={cn(
        MEMO_CARD_BASE_CLASSES,
        (hasStrip || selection) && "mb-0",
        showParentStrip && "rounded-t-none",
        showCommentPreview && "rounded-b-none",
        className,
      )}
      ref={cardRef}
      style={isEditing ? { minHeight: initialEditHeight } : undefined}
      tabIndex={readonly ? -1 : 0}
    >
      {/* The pinned mark steps aside while the memo is edited in place. */}
      {showPinned && memoData.pinned && !isEditing && <MemoPinnedMark />}
      <MemoHeader
        cardRef={cardRef}
        timeDisplay={timeDisplay}
        showCreator={showCreator}
        showVisibility={showVisibility}
        showSpace={showSpace}
      />

      {pending && !isEditing && <SyncFailureNotice item={pending} />}

      <MemoBody compact={compact} showCreator={showCreator} />

      {previewState.items.length > 0 && (
        <Suspense fallback={null}>
          <PreviewImageDialog
            open={previewState.open}
            onOpenChange={setPreviewOpen}
            items={previewState.items}
            initialIndex={previewState.index}
            drawingContext={{ memo: memoData, canEdit: !readonly && isCreatorOrInstanceAdmin(memoData, currentUser) }}
          />
        </Suspense>
      )}

      {props.onShareImageDialogOpenChange && props.shareImageDialogOpen && (
        <Suspense fallback={null}>
          <MemoShareImageDialog open onOpenChange={props.onShareImageDialogOpenChange} />
        </Suspense>
      )}
    </article>
  );

  const content = (
    <>
      {showParentStrip && <MemoParentStripView />}
      {article}
      {showCommentPreview && <MemoCommentListView />}
    </>
  );

  const selectable = !readonly && !pending && selection?.eligible.has(memoData.name);
  return (
    <MemoViewContext.Provider value={contextValue}>
      {selection ? (
        <div className="relative mb-2 w-full">
          <div inert={selecting} className={cn(selecting && !selectable && "opacity-60")}>
            {content}
          </div>
          {selecting && selectable && <SelectionButton disabled={selection.busy} onClick={() => selection.toggle(memoData.name)} />}
        </div>
      ) : hasStrip ? (
        <div className="w-full mb-2">{content}</div>
      ) : (
        article
      )}
    </MemoViewContext.Provider>
  );
});

function SelectionButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const t = useTranslate();
  const { memo, blurred } = useMemoViewContext();
  const selected = useContext(SelectedMemoNamesContext)?.has(memo.name);
  const label = blurred ? memo.name : getMemoLabel(memo, 80) || memo.name;
  return (
    <button
      type="button"
      aria-label={`${t("memo.batch.select")} · ${label}`}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "mu-focus absolute inset-0 cursor-pointer rounded-mu-lg border border-transparent transition-colors disabled:cursor-wait",
        selected ? "border-mu-primary/30 bg-mu-primary/5" : "hover:border-mu-primary/15",
      )}
    >
      <span
        className={cn(
          "absolute end-[19px] top-[15px] flex size-[18px] items-center justify-center rounded-full border",
          selected ? "border-mu-primary bg-mu-primary text-mu-on-primary" : "border-mu-control-edge bg-mu-surface",
        )}
      >
        {selected && <CheckIcon className="mu-icon-sm" />}
      </span>
    </button>
  );
}

MemoView.displayName = "MemoView";

export default memo(MemoView);
