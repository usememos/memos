import { Code, ConnectError } from "@connectrpc/connect";
import { ArrowUpLeftFromCircleIcon } from "lucide-react";
import { useCallback, useEffect, useMemo as useReactMemo, useRef, useState } from "react";
import { Link, Navigate, useLocation, useParams } from "react-router-dom";
import MemoCommentSection, { type MemoCommentSectionHandle } from "@/components/MemoCommentSection";
import MemoParentPlaceholder, { type MemoParentStatus } from "@/components/MemoParentPlaceholder";
import MemoView, { type MemoViewHandle } from "@/components/MemoView";
import { createMemoNavigationState, resolveMemoDetailOrigin } from "@/components/MemoView/navigation";
import OfflineUnavailable from "@/components/OfflineUnavailable";
import { useAppSidebar } from "@/contexts/AppSidebarContext";
import { useAuth } from "@/contexts/AuthContext";
import { useInstance } from "@/contexts/InstanceContext";
import { useMemoBlur } from "@/contexts/MemoBlurContext";
import { MentionResolutionProvider } from "@/contexts/MentionResolutionContext";
import { useCanManageMemo } from "@/hooks/useCanManageMemo";
import { useDevicePreferences } from "@/hooks/useDevicePreferences";
import useMemoDetailError from "@/hooks/useMemoDetailError";
import { useInfiniteMemoComments, useMemo, useMemoLookup, useMemoRecord } from "@/hooks/useMemoQueries";
import { useSharedMemo, withShareAttachmentLinks } from "@/hooks/useMemoShareQueries";
import { usePendingComments } from "@/hooks/useOutbox";
import { getErrorMessage } from "@/lib/error";
import { LEGACY_MEMO_COMMENTS_ANCHOR_ID, MEMO_COMMENTS_ANCHOR_ID } from "@/lib/memo-comments";
import { memoNamePrefix } from "@/lib/resource-names";
import { showErrorToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { ROUTES } from "@/router/routes";
import type { Attachment } from "@/types/proto/api/attachment_service_pb";
import { State } from "@/types/proto/api/common_pb";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import { useTranslate } from "@/utils/i18n";
import { decodeAnchorFragment, findMemoAnchorTarget } from "@/utils/markdown-manipulation";
import { isCreatorOrInstanceAdmin } from "@/utils/user";

const MemoSidebarRegistration = ({
  memo,
  parentMemo,
  parentStatus,
  onParentRetry,
  from,
  commentCount,
  readonly,
  onEdit,
  onCommentsOpen,
  onCommentCreate,
  onShareImageOpen,
}: {
  memo: Memo;
  parentMemo?: Memo;
  parentStatus?: MemoParentStatus;
  onParentRetry?: () => void;
  from: string;
  commentCount?: number;
  readonly: boolean;
  onEdit: () => void;
  onCommentsOpen: () => void;
  onCommentCreate: () => void;
  onShareImageOpen: () => void;
}) => {
  const { setMemoDetail } = useAppSidebar();

  useEffect(() => {
    setMemoDetail({
      memo,
      parentMemo,
      parentStatus,
      onParentRetry,
      from,
      commentCount,
      readonly,
      onEdit,
      onCommentsOpen,
      onCommentCreate,
      onShareImageOpen,
    });
  }, [
    commentCount,
    from,
    memo,
    onCommentCreate,
    onCommentsOpen,
    onEdit,
    onShareImageOpen,
    parentMemo,
    parentStatus,
    onParentRetry,
    readonly,
    setMemoDetail,
  ]);

  useEffect(() => () => setMemoDetail(undefined), [setMemoDetail]);

  return null;
};

// What a reader presses to go elsewhere on the page: outline and comments links, and footnotes.
const IN_PAGE_LINK_SELECTOR = 'a[href^="#"], .mbe-footnote-ref, .mbe-footnote-backref';

const MemoDetail = () => {
  const t = useTranslate();
  const { currentUser, isInitialized: authInitialized } = useAuth();
  const { isInitialized: instanceInitialized } = useInstance();
  const [shareImageDialogOpen, setShareImageDialogOpen] = useState(false);
  const params = useParams();
  const location = useLocation();
  const { state: locationState, hash } = location;
  const memoViewRef = useRef<MemoViewHandle>(null);
  const commentSectionRef = useRef<MemoCommentSectionHandle>(null);
  const handleShareImageOpen = useCallback(() => setShareImageDialogOpen(true), []);
  const handleEdit = useCallback(() => memoViewRef.current?.openEditor(), []);
  // The memo keeps the width it has in a list: the reading column, or the whole window.
  const { fullWidth } = useDevicePreferences();
  const columnClassName = cn("mx-auto w-full", !fullWidth && "max-w-2xl");

  // Detect share mode from the route parameter.
  const shareToken = params.token;
  const isShareMode = !!shareToken;

  // Primary memo fetch — share token or direct name.
  const memoNameFromParams = params.uid ? `${memoNamePrefix}${params.uid}` : "";
  const {
    data: memoFromDirect,
    error: directError,
    isLoading: directLoading,
    isUnavailable: directUnavailable,
    fetchStatus: directFetchStatus,
  } = useMemo(memoNameFromParams, { enabled: !isShareMode && !!memoNameFromParams });
  const { data: memoFromShare, error: shareError, isLoading: shareLoading } = useSharedMemo(shareToken ?? "", { enabled: isShareMode });

  // With no server, the memo's own request cannot run. A list that showed the memo holds a
  // copy of it, and so does the outbox for a memo that was not sent yet: show that.
  const heldCopy = useMemoRecord(memoNameFromParams);
  const memo = isShareMode ? memoFromShare : (memoFromDirect ?? heldCopy ?? undefined);
  const error = isShareMode ? shareError : directError;
  const isLoading = isShareMode ? shareLoading : directLoading;
  const hasExplicitOrigin =
    !!locationState && typeof locationState === "object" && typeof (locationState as { from?: unknown }).from === "string";
  const resolvedOrigin = resolveMemoDetailOrigin(locationState, { memoArchived: memo?.state === State.ARCHIVED });
  const parentPage = !hasExplicitOrigin && !currentUser && memo?.state !== State.ARCHIVED ? ROUTES.EXPLORE : resolvedOrigin;
  const memoName = memo?.name ?? memoNameFromParams;
  // A Space admin can make another author's memo private and lose access on save.
  // Remember only the current visit, so opening a denied link still goes to 404.
  const canManage = useCanManageMemo(memoFromDirect, currentUser);
  const [managedVisit, setManagedVisit] = useState<string>();
  useEffect(() => {
    if (memoFromDirect && canManage && !isCreatorOrInstanceAdmin(memoFromDirect, currentUser)) setManagedVisit(location.key);
  }, [memoFromDirect, canManage, currentUser, location.key]);
  const displayMemo = useReactMemo(() => {
    if (!memo) return undefined;
    if (!isShareMode) return memo;
    return { ...memo, attachments: withShareAttachmentLinks(memo.attachments as Attachment[], shareToken!) };
  }, [isShareMode, memo, shareToken]);

  const missingShare = isShareMode && shareError instanceof ConnectError && shareError.code === Code.NotFound;
  useMemoDetailError({
    error: missingShare ? null : (error as Error | null),
  });

  const {
    data: fetchedParent,
    error: parentError,
    isUnavailable: parentUnavailable,
    refetch: refetchParent,
  } = useMemo(memo?.parent || "", {
    enabled: !isShareMode && !!memo?.parent,
  });

  // Private parents return 401 to guests. The transport still owns session
  // recovery; only a settled guest view treats that result as unavailable.
  const guestParentDenied =
    authInitialized && !currentUser && parentError instanceof ConnectError && parentError.code === Code.Unauthenticated;
  const parentStatus: MemoParentStatus | undefined =
    !isShareMode && memo?.parent
      ? parentUnavailable || guestParentDenied
        ? "unavailable"
        : parentError
          ? "error"
          : !fetchedParent
            ? "loading"
            : undefined
      : undefined;
  const parentMemo = parentStatus ? undefined : fetchedParent;
  const parentBlurred = useMemoBlur(parentMemo).hidden;
  const handleParentRetry = useCallback(() => {
    void refetchParent();
  }, [refetchParent]);

  const {
    data: fetchedComments = [],
    error: commentsError,
    fetchNextPage: fetchNextComments,
    hasNextPage: hasNextComments,
    isError: isCommentsError,
    isFetching: isFetchingComments,
    isFetchingNextPage: isFetchingNextComments,
  } = useInfiniteMemoComments(memoName, {
    enabled: !isShareMode && !!memo,
  });
  // The thread is newest first, so comments still in the outbox lead it, the latest one on
  // top. One the server has just confirmed can be in both for a moment; the fetched copy wins.
  const pendingComments = usePendingComments(isShareMode ? undefined : memoName);
  const comments = useReactMemo(() => {
    if (pendingComments.length === 0) return fetchedComments;
    const fetchedNames = new Set(fetchedComments.map((comment) => comment.name));
    return [...pendingComments.filter((comment) => !fetchedNames.has(comment.name)).reverse(), ...fetchedComments];
  }, [fetchedComments, pendingComments]);
  const commentCount = memo ? Math.max(memo.commentCount, comments.length) : 0;

  // A reader who goes elsewhere on the page, or into an editor, dismisses a link whose comment still loads,
  // until the link is followed again.
  const isLinkDismissedRef = useRef(false);
  useEffect(() => {
    const dismissLink = ({ target, type }: Event) => {
      const selector = type === "click" ? IN_PAGE_LINK_SELECTOR : ".memo-editor-root";
      if (target instanceof Element && target.closest(selector)) isLinkDismissedRef.current = true;
    };
    document.addEventListener("click", dismissLink, true);
    document.addEventListener("focusin", dismissLink);
    return () => {
      document.removeEventListener("click", dismissLink, true);
      document.removeEventListener("focusin", dismissLink);
    };
  }, []);
  const handleCommentsOpen = useCallback(() => {
    isLinkDismissedRef.current = true;
    commentSectionRef.current?.scrollIntoView();
    window.history.replaceState(window.history.state, "", `${location.pathname}${location.search}#${MEMO_COMMENTS_ANCHOR_ID}`);
  }, [location.pathname, location.search]);

  const handleCommentCreate = useCallback(() => {
    handleCommentsOpen();
    void commentSectionRef.current?.openEditor();
  }, [handleCommentsOpen]);

  // A link can name a comment on a page of the thread that is not loaded yet. It is looked up before
  // more pages are loaded for it, so that a heading link does not load the whole thread.
  const fragment = decodeAnchorFragment(hash);
  const isCommentSectionLink = fragment === MEMO_COMMENTS_ANCHOR_ID || fragment === LEGACY_MEMO_COMMENTS_ANCHOR_ID;
  const linkedCommentName = `${memoNamePrefix}${fragment}`;
  const mayBeOnLaterPage = !isShareMode && fragment !== "" && !isCommentSectionLink && hasNextComments;
  const { data: linkedComment } = useMemoLookup(linkedCommentName, { enabled: mayBeOnLaterPage });
  const isOnLaterPage = mayBeOnLaterPage && linkedComment?.parent === memoName && linkedComment.state === State.NORMAL;

  // Scroll to the hash target once it's in the DOM. The effect re-runs as the memo loads (footnote
  // anchors) and as comments arrive (comment anchors), since the target may render in either; the
  // ref guards against re-scrolling the same hash on every later comments page-load.
  const scrolledHashRef = useRef("");
  const provisionalTargetRef = useRef<Element | null>(null);
  const hasTriedRef = useRef(false);
  const reportedErrorRef = useRef<Error | null>(null);
  const linkVisit = `${location.key}${hash}`;
  const linkVisitRef = useRef(linkVisit);
  useEffect(() => {
    if (linkVisitRef.current !== linkVisit) {
      linkVisitRef.current = linkVisit;
      isLinkDismissedRef.current = false;
      provisionalTargetRef.current = null;
      hasTriedRef.current = false;
    }
    if (!hash) return;
    const scrollKey = `${memoName}\0${hash}`;
    if (scrolledHashRef.current === scrollKey) return;
    const commentSection = commentSectionRef.current;
    if (commentSection && isCommentSectionLink) {
      scrolledHashRef.current = scrollKey;
      commentSection.scrollIntoView();
      return;
    }
    if (isLinkDismissedRef.current) return;

    // A legacy #comments link on a share-token page has no comment section. Let it
    // resolve to a historical body heading instead of turning into a dead fragment.
    const el = findMemoAnchorTarget(document, memoName, fragment);
    if (!el) {
      // An error the query still holds from before the link was followed does not stop it: each visit tries once.
      if (isFetchingComments) {
        hasTriedRef.current = true;
      } else if (isOnLaterPage && (!isCommentsError || !hasTriedRef.current)) {
        hasTriedRef.current = true;
        void fetchNextComments();
      } else if (isOnLaterPage && reportedErrorRef.current !== commentsError) {
        reportedErrorRef.current = commentsError;
        showErrorToast(getErrorMessage(commentsError));
      }
      return;
    }
    // A comment shown from the reading copy leaves the page if the first answer does not hold it. The
    // link is done once the comments have settled; until then, only a new element is scrolled to.
    // No link counts as done meanwhile, so that going back to an earlier one scrolls again.
    const isProvisional = isFetchingComments && comments.some((comment) => comment.name === linkedCommentName);
    const previousTarget = provisionalTargetRef.current;
    provisionalTargetRef.current = isProvisional ? el : null;
    scrolledHashRef.current = isProvisional ? "" : scrollKey;
    if (el === previousTarget) return;
    // Chromium ignores a smooth scroll that starts while the one to the previous target still runs.
    el.scrollIntoView({ behavior: previousTarget ? "instant" : "smooth", block: "center" });
  }, [hash, linkVisit, memo, memoName, comments, isOnLaterPage, isFetchingComments, isCommentsError, commentsError, fetchNextComments]);

  // Keep the query mounted while revalidating a cached denial. Redirecting
  // earlier would abort the request that could confirm restored access.
  if (!isShareMode && directUnavailable && directFetchStatus === "idle" && !directError) {
    return <Navigate to={managedVisit === location.key ? parentPage : "/404"} replace />;
  }

  if (isShareMode) {
    if (missingShare) {
      return (
        <p role="status" className="py-10 text-center text-mu-text">
          {t("error.share-link-unavailable")}
        </p>
      );
    }
    if ((error instanceof ConnectError && error.code === Code.Unauthenticated) || (!isLoading && !memo)) {
      return <Navigate to="/404" replace />;
    }
  }

  // The server does not answer and nothing here holds this memo.
  if (!isShareMode && !memo && directFetchStatus === "paused") {
    return (
      <div className={columnClassName}>
        <OfflineUnavailable />
      </div>
    );
  }

  // Start the permitted requests as soon as routing is unlocked, but do not
  // expose content before tag-blur and instance display settings settle.
  if (isLoading || !memo || !displayMemo || !authInitialized || !instanceInitialized) {
    return null;
  }
  const mentionResolutionContents = [displayMemo.content, ...comments.map((comment) => comment.content)];
  const userResolutionNames = Array.from(
    new Set([displayMemo, ...comments].flatMap((item) => [item.creator, ...(item.reactions ?? []).map((reaction) => reaction.creator)])),
  );
  return (
    <div className={columnClassName}>
      <MentionResolutionProvider contents={mentionResolutionContents} userNames={userResolutionNames}>
        <MemoSidebarRegistration
          memo={displayMemo}
          parentMemo={parentMemo}
          parentStatus={parentStatus}
          onParentRetry={handleParentRetry}
          from={parentPage}
          commentCount={isShareMode ? undefined : commentCount}
          readonly={isShareMode}
          onEdit={handleEdit}
          onCommentsOpen={handleCommentsOpen}
          onCommentCreate={handleCommentCreate}
          onShareImageOpen={handleShareImageOpen}
        />
        {!isShareMode && parentStatus && (
          <div className="mb-2 md:hidden">
            <MemoParentPlaceholder status={parentStatus} onRetry={handleParentRetry} />
          </div>
        )}
        {!isShareMode && parentMemo && (
          <div className="w-auto inline-block mb-2 md:hidden">
            <Link
              className="px-3 py-1 border border-mu-line rounded-mu-lg max-w-xs w-auto mu-body flex flex-row justify-start items-center flex-nowrap text-mu-text-secondary hover:shadow hover:opacity-80"
              to={`/${parentMemo.name}`}
              state={createMemoNavigationState(parentPage)}
              viewTransition
            >
              <ArrowUpLeftFromCircleIcon className="mu-icon shrink-0 opacity-60 mr-2" />
              <span className="truncate">{parentBlurred ? t("memo.parent-memo") : parentMemo.content}</span>
            </Link>
          </div>
        )}
        <MemoView
          ref={memoViewRef}
          key={displayMemo.name}
          memo={displayMemo}
          compact={false}
          parentPage={parentPage}
          shareImageDialogOpen={shareImageDialogOpen}
          showCreator
          showVisibility
          showPinned
          showSpace
          onShareImageDialogOpenChange={setShareImageDialogOpen}
        />
        {!isShareMode && (
          <MemoCommentSection
            ref={commentSectionRef}
            memo={displayMemo}
            comments={comments}
            commentCount={commentCount}
            parentPage={parentPage}
            hasMoreComments={hasNextComments}
            isFetchingMoreComments={isFetchingNextComments}
            onLoadMoreComments={fetchNextComments}
          />
        )}
      </MentionResolutionProvider>
    </div>
  );
};

export default MemoDetail;
