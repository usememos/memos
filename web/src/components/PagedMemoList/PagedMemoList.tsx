import { Button, Skeleton } from "@usememos/ui";
import { ArrowUpIcon, CloudOffIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAppSidebar } from "@/contexts/AppSidebarContext";
import { useAuth } from "@/contexts/AuthContext";
import { useInstance } from "@/contexts/InstanceContext";
import { getAboutSearchQuery, isSearchFilter, type MemoFilter, useMemoFilterContext } from "@/contexts/MemoFilterContext";
import { MentionResolutionProvider } from "@/contexts/MentionResolutionContext";
import { useNewMemo } from "@/contexts/NewMemoContext";
import { useView } from "@/contexts/ViewContext";
import useCurrentUser from "@/hooks/useCurrentUser";
import { useDelayedFlag } from "@/hooks/useDelayedFlag";
import { useDevicePreferences } from "@/hooks/useDevicePreferences";
import { useInfiniteMemos, useInfiniteSemanticSearch } from "@/hooks/useMemoQueries";
import { hoistMemoToFront } from "@/hooks/useMemoSorting";
import { useOutboxItems } from "@/hooks/useOutbox";
import { useReachability } from "@/hooks/useReachability";
import i18n from "@/i18n";
import { combineCELFilters } from "@/lib/cel-filter";
import { DEFAULT_LIST_MEMOS_PAGE_SIZE, LOADING_INDICATOR_DELAY_MS } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { ROUTES } from "@/router/routes";
import { State } from "@/types/proto/api/common_pb";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import { useTranslate } from "@/utils/i18n";
import { isSuperUser } from "@/utils/user";
import ColumnGrid, { ColumnGridUntrappedProvider, columnCountForWidth, GRID_GAP } from "../ColumnGrid";
import MemoFilters from "../MemoFilters";
import { MEMO_CARD_BASE_CLASSES } from "../MemoView/constants";
import OfflineUnavailable from "../OfflineUnavailable";
import Placeholder from "../Placeholder";
import EmptyLine from "./EmptyLine";
import MemoListError from "./MemoListError";
import { MemoSelectionProvider } from "./MemoSelection";
import { estimateMemoCardHeight } from "./memoCardHeight";

// Memo identity for React keys and grid planning. The pages use it for their renderer keys too,
// so flow-list and grid identity can never drift apart. Deliberately name-only: content updates
// reconcile in place (updateTime is a protobuf Timestamp object, not usable in a template string).
export const getMemoKey = (memo: Memo) => memo.name;

const MAX_COLUMN_WIDTH = 420;

/** Memos still loading: skeleton cards in the shape of the memos about to appear. */
const Loader = ({ count = 3 }: { count?: number }) => {
  const t = useTranslate();
  return (
    <div className="flex w-full flex-col" aria-busy="true" aria-label={t("editor.blocks.loading")}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className={MEMO_CARD_BASE_CLASSES}>
          <Skeleton width="30%" height={12} />
          <Skeleton />
          <Skeleton width="70%" />
        </div>
      ))}
    </div>
  );
};

interface Props {
  renderer: (memo: Memo, options: { compact: boolean }) => ReactElement;
  listSort?: (list: Memo[]) => Memo[];
  state?: State;
  orderBy?: string;
  filter?: string;
  contextFilter?: string;
  pageSize?: number;
  showCreator?: boolean;
  enabled?: boolean;
  /** Route-owned content rendered before the list and inside column one in grid mode. */
  renderLeading?: (options: { useGrid: boolean }) => ReactNode;
  /** Route-owned content spanning the full list width above every column (e.g. a page identity block). */
  renderHeader?: (options: { useGrid: boolean }) => ReactNode;
  /** Route-owned first-use content for an empty, unfiltered list. Without it the generic placeholder shows. */
  emptyState?: ReactNode;
  /**
   * Show the current user's unsent memos at the top. Set by the list a composer belongs to:
   * the browser cannot evaluate a filter, so an unsent memo shows where it was written and
   * not in other filtered views.
   */
  showPending?: boolean;
  /** With `showPending`: only unsent memos filed in this Space. */
  pendingSpace?: string;
  /** With `showPending`: no unsent memos filed in these Spaces. */
  pendingHiddenSpaces?: readonly string[];
}

const NO_MEMOS: Memo[] = [];

/** When a kept list was last refreshed: the time for today, the day and time for any other day. */
const formatAsOf = (timestamp: number): string => {
  const date = new Date(timestamp);
  const today = date.toDateString() === new Date().toDateString();
  return today
    ? date.toLocaleTimeString(i18n.language, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString(i18n.language, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

function useAutoFetchWhenNotScrollable({
  enabled,
  hasNextPage,
  isFetchingNextPage,
  memoCount,
  onFetchNext,
}: {
  enabled: boolean;
  hasNextPage: boolean | undefined;
  isFetchingNextPage: boolean;
  memoCount: number;
  onFetchNext: () => Promise<unknown>;
}) {
  const autoFetchTimeoutRef = useRef<number | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const isPageScrollable = useCallback(() => {
    const documentHeight = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
    return documentHeight > window.innerHeight + 100;
  }, []);

  const checkAndFetchIfNeeded = useCallback(async () => {
    if (autoFetchTimeoutRef.current) {
      clearTimeout(autoFetchTimeoutRef.current);
    }

    await new Promise((resolve) => setTimeout(resolve, 200));

    const shouldFetch = enabledRef.current && !isPageScrollable() && hasNextPage && !isFetchingNextPage && memoCount > 0;

    if (shouldFetch) {
      await onFetchNext();

      if (enabledRef.current) {
        autoFetchTimeoutRef.current = window.setTimeout(() => {
          void checkAndFetchIfNeeded();
        }, 500);
      }
    }
  }, [enabled, hasNextPage, isFetchingNextPage, memoCount, isPageScrollable, onFetchNext]);

  useEffect(() => {
    if (enabled && !isFetchingNextPage && memoCount > 0) {
      void checkAndFetchIfNeeded();
    }
  }, [enabled, memoCount, isFetchingNextPage, checkAndFetchIfNeeded]);

  useEffect(() => {
    if (!enabled && autoFetchTimeoutRef.current) {
      clearTimeout(autoFetchTimeoutRef.current);
      autoFetchTimeoutRef.current = null;
    }
  }, [enabled]);

  useEffect(() => {
    return () => {
      if (autoFetchTimeoutRef.current) {
        clearTimeout(autoFetchTimeoutRef.current);
      }
    };
  }, []);
}

const PagedMemoList = (props: Props) => {
  const t = useTranslate();
  const { isUserSettingsInitialized } = useAuth();
  const { filters, memoView, removeFilter, setFilters, setMemoView } = useMemoFilterContext();
  const { setQuickFindOpen } = useAppSidebar();
  const { maxColumns } = useView();
  const { compactMode, fullWidth, includeComments } = useDevicePreferences();
  // A memo's comment preview collapses to one row while the list holds the comments themselves.
  const estimateHeight = useCallback(
    (memo: Memo, options: { columnWidth: number }) => estimateMemoCardHeight(memo, { ...options, commentsCollapsed: includeComments }),
    [includeComments],
  );
  // maxColumns is a ceiling: 1 = single reading column, 0 = as many as fit. The single
  // column renders in normal document flow; anything wider becomes the packed grid.
  const multiColumn = maxColumns !== 1;

  // Measure the available width: when it only fits one column anyway, render the flow
  // layout rather than a degenerate one-column grid (capped tiles, composer-as-tile).
  // Only the boolean is stored, so continuous resizes re-render nothing until the
  // one-column threshold is actually crossed.
  const layoutMeasureRef = useRef<HTMLDivElement>(null);
  const [fitsGridWidth, setFitsGridWidth] = useState<boolean | undefined>(undefined);
  useLayoutEffect(() => {
    const el = layoutMeasureRef.current;
    if (!el) return;
    const apply = (nextWidth: number) => setFitsGridWidth(columnCountForWidth(nextWidth) >= 2);
    apply(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => apply(entries[0]?.contentRect.width ?? el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const useGrid = multiColumn && (fitsGridWidth ?? true);
  // Grid tiles are always bounded/compact; the narrow-width fallback behaves exactly like
  // maxColumns = 1, so it respects the user's own compact setting. Centralized here so the
  // pages don't each repeat the policy.
  const effectiveCompact = compactMode || useGrid;

  // An AI search ("Find memos about …") lists the same scope and filters by closeness to its
  // phrase instead of by time, so it swaps the query and keeps everything around it.
  const aboutQuery = getAboutSearchQuery(filters);
  const listFilter = combineCELFilters(props.contextFilter, props.filter);
  const state = props.state || State.NORMAL;
  const listQuery = useInfiniteMemos(
    {
      state,
      orderBy: props.orderBy || "create_time desc",
      filter: listFilter,
      pageSize: props.pageSize || DEFAULT_LIST_MEMOS_PAGE_SIZE,
    },
    { enabled: (props.enabled ?? true) && !aboutQuery },
  );
  const aboutSearchQuery = useInfiniteSemanticSearch(
    {
      query: aboutQuery ?? "",
      filter: listFilter,
      state,
      pageSize: props.pageSize || DEFAULT_LIST_MEMOS_PAGE_SIZE,
    },
    { enabled: (props.enabled ?? true) && !!aboutQuery },
  );
  const {
    data,
    dataUpdatedAt,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading,
    isError,
    error,
    isFetchNextPageError,
    isPaused,
    refetch,
  } = aboutQuery ? aboutSearchQuery : listQuery;

  // Tag settings decide whether sensitive memo content must be blurred. Keep that
  // privacy boundary, but do not wait for unrelated memo views or instance settings.
  const isDisplayPending = isLoading || !isUserSettingsInitialized;
  // A failed first page leaves nothing to show; a failed later page keeps what already
  // loaded. Either way, automatic pagination pauses until the user retries.
  const isInitialError = isError && !isFetchNextPageError;
  const canPaginate = !isDisplayPending && !isError;
  const showLoader = useDelayedFlag(isDisplayPending, LOADING_INDICATOR_DELAY_MS);

  // Memos still in the outbox, newest first. Comments show under their parent, not here.
  // They lead the plain timeline only: whether one belongs in a filtered view is the server's
  // call, and showing it there would put a memo under a tag it does not have.
  const hasFilters = filters.length > 0 || memoView !== undefined;
  const outboxItems = useOutboxItems();
  const { showPending, pendingSpace, pendingHiddenSpaces } = props;
  const pendingMemos = useMemo(() => {
    if (!showPending || hasFilters || outboxItems.length === 0) return NO_MEMOS;
    return outboxItems
      .map((item) => item.memo)
      .filter((memo) => !memo.parent && (!pendingSpace || memo.space === pendingSpace))
      .filter((memo) => !memo.space || !pendingHiddenSpaces?.includes(memo.space))
      .reverse();
  }, [outboxItems, showPending, hasFilters, pendingSpace, pendingHiddenSpaces]);

  // Flatten pages into a single array of memos, led by the unsent ones. A memo the server
  // has just confirmed can be in both for a moment; the loaded copy wins.
  const memos = useMemo(() => {
    const loaded = data?.pages.flatMap((page) => page.memos) || [];
    if (pendingMemos.length === 0) return loaded;
    const loadedNames = new Set(loaded.map((memo) => memo.name));
    return [...pendingMemos.filter((memo) => !loadedNames.has(memo.name)), ...loaded];
  }, [data, pendingMemos]);

  // Apply custom sorting if provided, otherwise use memos directly, then hoist
  // a freshly created memo to the very top so it stays visible above pins.
  const { newMemoName } = useNewMemo();
  const sortedMemoList = useMemo(() => {
    // Keep AI matches in relevance order. Apply state changes locally, including Undo,
    // so moving a memo doesn't spend another search request on every loaded page.
    if (aboutQuery) return memos.filter((memo) => memo.state === state);
    const sorted = props.listSort ? props.listSort(memos) : memos;
    return hoistMemoToFront(sorted, newMemoName);
  }, [memos, props.listSort, newMemoName, aboutQuery, state]);

  // Auto-fetch hook: fetches more content when page isn't scrollable
  useAutoFetchWhenNotScrollable({
    enabled: canPaginate,
    hasNextPage,
    isFetchingNextPage,
    memoCount: sortedMemoList.length,
    onFetchNext: fetchNextPage,
  });

  // Infinite scroll: fetch more when user scrolls near bottom
  useEffect(() => {
    if (!canPaginate || !hasNextPage) return;

    const handleScroll = () => {
      const nearBottom = window.innerHeight + window.scrollY >= document.body.offsetHeight - 300;
      if (nearBottom && !isFetchingNextPage) {
        fetchNextPage();
      }
    };

    window.addEventListener("scroll", handleScroll);
    return () => window.removeEventListener("scroll", handleScroll);
  }, [canPaginate, hasNextPage, isFetchingNextPage, fetchNextPage]);

  const leadingContent = props.renderLeading?.({ useGrid });
  const headerContent = props.renderHeader?.({ useGrid });

  // A freshly created memo is hoisted to the front; pin it to the top of column one so it
  // appears right under the composer instead of dropping into a random (shortest) column.
  // An unsent memo shows even while the list itself is loading or could not load: it lives in
  // the browser, and the server being away is exactly when it must stay visible.
  const displayMemoList = !isUserSettingsInitialized ? NO_MEMOS : isLoading || isInitialError ? pendingMemos : sortedMemoList;
  const firstMemo = displayMemoList[0];
  const priorityKey = newMemoName && firstMemo?.name === newMemoName ? getMemoKey(firstMemo) : undefined;

  // Stable reference so MentionResolutionProvider's memo (keyed on the array) actually holds.
  const contents = useMemo(() => displayMemoList.map((memo) => memo.content), [displayMemoList]);
  const userNames = useMemo(
    () =>
      Array.from(
        new Set(
          displayMemoList.flatMap((memo) => [
            ...(props.showCreator ? [memo.creator] : []),
            ...(memo.reactions ?? []).map((reaction) => reaction.creator),
          ]),
        ),
      ),
    [props.showCreator, displayMemoList],
  );

  const isEmpty = !isDisplayPending && !isError && !isFetchingNextPage && !hasNextPage && displayMemoList.length === 0;
  const clearFilters = () => {
    setFilters([]);
    setMemoView(undefined);
  };
  // A word search that found nothing offers the same words as an AI search, when there is one to
  // run; an administrator of an instance without it is pointed at where to set it up.
  const { profile } = useInstance();
  const currentUser = useCurrentUser();
  const navigate = useNavigate();
  const searchWords = filters.filter((filter) => filter.factor === "contentSearch").map((filter) => filter.value);
  const searchPhrase = searchWords.join(" ");
  const canSearchAbout = Boolean(currentUser && profile.aiFeatures?.semanticSearch);
  const noMatchActions = [
    ...(searchPhrase && canSearchAbout
      ? [
          {
            label: t("search.find-about", { query: searchPhrase }),
            onAction: () =>
              setFilters([
                ...filters.filter((filter) => filter.factor !== "contentSearch"),
                { factor: "aboutSearch", value: searchPhrase } satisfies MemoFilter,
              ]),
          },
        ]
      : []),
    { label: t("memo.clear-filters"), onAction: clearFilters },
    ...(searchPhrase && !canSearchAbout && isSuperUser(currentUser)
      ? [{ label: t("search.set-up-ai"), onAction: () => navigate(`${ROUTES.SETTING}#ai`) }]
      : []),
  ];
  // The server does not answer and this view was never loaded here: there is nothing to show,
  // which is neither an empty list nor a failed search.
  const isUnavailableOffline = isPaused && data === undefined;
  // No results is neutral and offers the way out; first use belongs to the route.
  const emptyPlaceholder = !isEmpty ? null : isUnavailableOffline ? (
    <OfflineUnavailable />
  ) : aboutQuery ? (
    <EmptyLine message={t("search.about-none", { query: aboutQuery })} />
  ) : hasFilters ? (
    <EmptyLine message={t("memo.no-matching-memos")} actions={noMatchActions} />
  ) : (
    (props.emptyState ?? <Placeholder scene="memo" message={t("message.no-data")} className="w-full" />)
  );
  const initialLoader = isDisplayPending && showLoader ? <Loader /> : null;
  // Only a query the user typed can be edited or cleared from the error; facet and scope
  // filters are fixed by the route.
  const hasSearch = filters.some(isSearchFilter);
  const errorNotice =
    !isDisplayPending && isError ? (
      <MemoListError
        error={error}
        aboutQuery={aboutQuery}
        onRetry={isFetchNextPageError ? fetchNextPage : refetch}
        onEditQuery={hasSearch ? () => setQuickFindOpen(true) : undefined}
        onClearQuery={hasSearch ? () => removeFilter(isSearchFilter) : undefined}
      />
    ) : null;
  const initialError = isInitialError ? errorNotice : null;
  // An AI search can take a moment; a screen reader hears when its results are in.
  const aboutResultCount = aboutQuery && !isDisplayPending && !isError ? displayMemoList.length : undefined;
  const aboutAnnouncement = (
    <p role="status" className="mu-visually-hidden">
      {aboutResultCount !== undefined && aboutResultCount > 0
        ? t("search.about-count", { count: aboutResultCount, query: aboutQuery })
        : ""}
    </p>
  );
  const pageError = isFetchNextPageError ? errorNotice : null;

  // Offline, the list is what this device kept at the last visit. One line says how fresh it is.
  const unreachable = useReachability() === "unreachable";
  const freshness =
    unreachable && data !== undefined && dataUpdatedAt > 0 ? (
      <p data-list-freshness className="flex w-full items-center gap-1.5 px-1 mu-caption text-mu-text-secondary">
        <CloudOffIcon aria-hidden="true" className="mu-icon-xs shrink-0" />
        <span>{t("offline.as-of", { time: formatAsOf(dataUpdatedAt) })}</span>
      </p>
    ) : null;

  // Column one is the action column: the composer and any active filters head it, and the
  // empty state follows them. The newest memo also lands directly beneath them (priorityKey
  // above). Every vertical seam inside the stack uses GRID_GAP so y-spacing matches the
  // grid's x-spacing exactly.
  const gridLeading =
    leadingContent || hasFilters || freshness || initialLoader || emptyPlaceholder || initialError ? (
      <div className="flex w-full flex-col" style={{ gap: GRID_GAP }}>
        {leadingContent}
        <MemoFilters />
        {aboutAnnouncement}
        {freshness}
        {initialLoader}
        {initialError}
        {emptyPlaceholder}
      </div>
    ) : undefined;

  // Pagination controls are identical across both layouts.
  const footer = (
    <>
      {pageError}
      {isFetchingNextPage && <Loader count={1} />}
      {!isFetchingNextPage && (hasNextPage || displayMemoList.length > 0) && <BackToTop />}
    </>
  );

  const children = (
    <MentionResolutionProvider contents={contents} userNames={userNames}>
      <div ref={layoutMeasureRef} className="w-full">
        <div className={cn("flex flex-col justify-start w-full mx-auto", useGrid || fullWidth ? "max-w-none" : "max-w-2xl")}>
          {useGrid ? (
            <>
              <ColumnGridUntrappedProvider>
                <ColumnGrid
                  items={displayMemoList}
                  getKey={getMemoKey}
                  renderItem={(memo) => props.renderer(memo, { compact: effectiveCompact })}
                  estimateHeight={estimateHeight}
                  header={headerContent}
                  leading={gridLeading}
                  priorityKey={priorityKey}
                  maxColumns={maxColumns}
                  maxColumnWidth={fullWidth ? undefined : MAX_COLUMN_WIDTH}
                />
              </ColumnGridUntrappedProvider>
              {!isDisplayPending && footer}
            </>
          ) : (
            <>
              {headerContent}
              {leadingContent}
              <MemoFilters className="mb-2" />
              {aboutAnnouncement}
              {/* The flow layout spaces its rows itself; the grid's leading stack uses a gap. */}
              {freshness && <div className="mb-2 w-full">{freshness}</div>}
              {initialLoader}
              {initialError}
              {displayMemoList.map((memo) => props.renderer(memo, { compact: effectiveCompact }))}
              {emptyPlaceholder}
              {!isDisplayPending && footer}
            </>
          )}
        </div>
      </div>
    </MentionResolutionProvider>
  );

  return (
    <MemoSelectionProvider
      memos={displayMemoList}
      outbox={outboxItems}
      owner={currentUser?.name}
      archived={state === State.ARCHIVED}
      scope={JSON.stringify([currentUser?.name, props.state, listFilter, memoView, filters])}
    >
      {children}
    </MemoSelectionProvider>
  );
};

const BackToTop = () => {
  const t = useTranslate();
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      const shouldShow = window.scrollY > 400;
      setIsVisible(shouldShow);
    };

    window.addEventListener("scroll", handleScroll);
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  const scrollToTop = () => {
    window.scrollTo({
      top: 0,
      behavior: "smooth",
    });
  };

  // Render nothing at all while hidden, so the list's end carries no phantom spacing.
  if (!isVisible) {
    return null;
  }

  return (
    <div className="my-4 flex w-full flex-row items-center justify-center opacity-70">
      <Button variant="ghost" iconEnd={<ArrowUpIcon />} onClick={scrollToTop}>
        {t("router.back-to-top")}
      </Button>
    </div>
  );
};

export default PagedMemoList;
