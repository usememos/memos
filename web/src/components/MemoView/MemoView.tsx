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
import { useMemoBlur } from "@/contexts/MemoBlurContext";
import { useResolvedUser } from "@/contexts/MentionResolutionContext";
import { useCanManageMemo } from "@/hooks/useCanManageMemo";
import useCurrentUser from "@/hooks/useCurrentUser";
import { usePendingMemo } from "@/hooks/useOutbox";
import { getMemoLabel } from "@/lib/memo-label";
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
  const [editorState, setEditorState] = useState<"reading" | "opening" | "editing">("reading");
  const [initialEditHeight, setInitialEditHeight] = useState<number>();
  const [cardWidth, setCardWidth] = useState(0);

  // The memo page opens this dialog from its sidebar too, and so keeps its state. A card in a list keeps its own.
  const [ownShareImageOpen, setOwnShareImageOpen] = useState(false);
  const shareImageOpen = props.shareImageDialogOpen ?? ownShareImageOpen;
  const setShareImageOpen = props.onShareImageDialogOpenChange ?? setOwnShareImageOpen;
  const openShareImage = useCallback(() => setShareImageOpen(true), [setShareImageOpen]);

  const currentUser = useCurrentUser();
  const creator = useResolvedUser(memoData.creator, { enabled: Boolean(showCreator || shareImageOpen) });
  const isArchived = memoData.state === State.ARCHIVED;
  // The outbox offers a local edit by its own action while the memo is waiting.
  const pending = usePendingMemo(memoData.name);
  const readonly = !useCanManageMemo(pending ? undefined : memoData, currentUser);
  const canOpenEditor = !isArchived && (!readonly || Boolean(pending));
  const editorOpen = editorState !== "reading" && canOpenEditor;
  const isEditing = editorOpen && editorState === "editing";
  const selection = useMemoSelection();
  const selecting = selection?.selecting;
  const setEditing = selection?.setEditing;
  useLayoutEffect(() => {
    if (!editorOpen || !setEditing) return;
    setEditing(memoData.name, true);
    return () => setEditing(memoData.name, false);
  }, [editorOpen, memoData.name, setEditing]);
  const location = useLocation();
  const parentPage = resolveMemoParentPage({
    explicitParentPage: parentPageProp,
    pathname: location.pathname,
    search: location.search,
    memoName: memoData.name,
  });

  const thread = memoData.parent && isMemoDetailPath(location.pathname, memoData.parent) ? memoData.parent : undefined;
  const blur = useMemoBlur(memoData, { thread });
  const { previewState, openPreview, setPreviewOpen } = useImagePreview();

  const focusMountedEditor = useCallback(() => {
    const editorRoot = cardRef.current?.querySelector<HTMLElement>('.memo-editor-root[contenteditable="true"]');
    const fallbackInput = cardRef.current?.querySelector<HTMLElement>("textarea, input");
    (editorRoot ?? fallbackInput)?.focus();
  }, []);

  // Keep the original card mounted while the session loads and restores its draft.
  const openEditor = useCallback(() => {
    if (!canOpenEditor || selecting) return;
    if (editorOpen) {
      if (isEditing) focusMountedEditor();
      return;
    }
    // A session that starts in focus mode has no inline editor height for its placeholder yet.
    setInitialEditHeight(cardRef.current?.getBoundingClientRect().height);
    setEditorState("opening");
  }, [canOpenEditor, editorOpen, focusMountedEditor, isEditing, selecting]);
  const closeEditor = useCallback(() => setEditorState("reading"), []);

  // The grid keys tiles by memo name (see getMemoKey), so the focused editor
  // identifies its own tile by name and untraps it for the duration.
  const { setUntrappedKey, clearUntrappedKey } = useColumnGridUntrapped();
  const handleFocusModeChange = useCallback(
    (isFocusMode: boolean) => {
      // The session reports its initial mode in a layout effect, before its first paint.
      setEditorState("editing");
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
    if (!shareImageOpen) {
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
  }, [shareImageOpen]);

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
      blur,
      isEditing,
      openEditor,
      closeEditor,
      onEditorFocusModeChange: handleFocusModeChange,
      openShareImage,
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
      blur,
      isEditing,
      openEditor,
      closeEditor,
      handleFocusModeChange,
      openShareImage,
      openPreview,
    ],
  );

  const article = (
    <article
      data-slot="memo-card"
      className={cn(
        MEMO_CARD_BASE_CLASSES,
        "pt-2",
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

      <MemoBody compact={compact} showCreator={showCreator} editorOpen={editorOpen} />

      {previewState.items.length > 0 && (
        <Suspense fallback={null}>
          <PreviewImageDialog
            open={previewState.open}
            onOpenChange={setPreviewOpen}
            items={previewState.items}
            initialIndex={previewState.index}
            drawingContext={{ memo: memoData, canEdit: !readonly && !isArchived && isCreatorOrInstanceAdmin(memoData, currentUser) }}
          />
        </Suspense>
      )}

      {shareImageOpen && (
        <Suspense fallback={null}>
          <MemoShareImageDialog open onOpenChange={setShareImageOpen} />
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
          {selecting && selectable && (
            <SelectionButton cardRef={cardRef} disabled={selection.busy} onClick={() => selection.toggle(memoData.name)} />
          )}
        </div>
      ) : hasStrip ? (
        <div className="w-full mb-2">{content}</div>
      ) : (
        article
      )}
    </MemoViewContext.Provider>
  );
});

function SelectionButton({
  cardRef,
  disabled,
  onClick,
}: {
  cardRef: React.RefObject<HTMLElement | null>;
  disabled: boolean;
  onClick: () => void;
}) {
  const t = useTranslate();
  const { memo, blur } = useMemoViewContext();
  const selected = useContext(SelectedMemoNamesContext)?.has(memo.name);
  // The menu that started selection unmounts. Only its card should take focus on entry.
  const [startedHere] = useState(selected);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!startedHere) return;
    const card = cardRef.current;
    button.current?.focus({ preventScroll: true });
    return () => {
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) card?.focus({ preventScroll: true });
      });
    };
  }, [startedHere, cardRef]);
  const label = blur.hidden ? memo.name : getMemoLabel(memo, 80) || memo.name;
  return (
    <button
      ref={button}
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
          "absolute end-[19px] top-[11px] flex size-[18px] items-center justify-center rounded-full border",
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
