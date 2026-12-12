import { Badge, Button, Checkbox, Dialog, Input, Textarea, Toggle, ToggleGroup, Tooltip } from "@usememos/ui";
import { CornerDownLeftIcon, SearchIcon } from "lucide-react";
import { type ChangeEvent, type FormEvent, type KeyboardEvent, useEffect, useId, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAppSidebar } from "@/contexts/AppSidebarContext";
import { useInstance } from "@/contexts/InstanceContext";
import { getFilterSearch, isSearchFilter, type MemoFilter, useMemoFilterContext } from "@/contexts/MemoFilterContext";
import { useSpaceContext } from "@/contexts/SpaceContext";
import useCurrentUser from "@/hooks/useCurrentUser";
import { useMemoViews } from "@/hooks/useUserQueries";
import { getMemoViewId, isMemoCollectionRoute } from "@/lib/memo-views";
import { extractSpaceUidFromName, formatSpaceUidForDisplay } from "@/lib/space-display";
import { getCollectionCreator, ROUTES, resolveCollectionRoute, withCollectionCreator } from "@/router/routes";
import { useTranslate } from "@/utils/i18n";
import { getRouteActionPolicy, getSidebarRouteKind } from "./routes";

export type QuickFindMode = "text" | "cel";

/** How a Text search runs: by the words it contains, or through AI by what it is about. */
export type QuickFindSearch = "words" | "about";

const buildSearchFilters = (query: string, mode: QuickFindMode, search: QuickFindSearch = "words"): MemoFilter[] => {
  const trimmed = query.trim();
  if (mode === "cel") return trimmed ? [{ factor: "celSearch", value: trimmed }] : [];
  if (search === "about") return trimmed ? [{ factor: "aboutSearch", value: trimmed }] : [];
  return Array.from(new Set(trimmed.split(/\s+/).filter(Boolean))).map((value) => ({ factor: "contentSearch", value }));
};

export const buildQuickFindFilters = (
  query: string,
  currentFilters: MemoFilter[],
  preserveCurrentScope: boolean,
  mode: QuickFindMode,
  search: QuickFindSearch = "words",
): MemoFilter[] => {
  const scopeFilters = preserveCurrentScope ? currentFilters.filter((filter) => !isSearchFilter(filter)) : [];
  return [...scopeFilters, ...buildSearchFilters(query, mode, search)];
};

/** The inverse of buildQuickFindFilters: the query and mode that the active filters were submitted with. */
export const readQuickFindQuery = (filters: MemoFilter[]): { query: string; mode: QuickFindMode } => {
  const celSearch = filters.find((filter) => filter.factor === "celSearch");
  if (celSearch) return { query: celSearch.value, mode: "cel" };
  const aboutSearch = filters.find((filter) => filter.factor === "aboutSearch");
  if (aboutSearch) return { query: aboutSearch.value, mode: "text" };
  return {
    query: filters
      .filter((filter) => filter.factor === "contentSearch")
      .map((filter) => filter.value)
      .join(" "),
    mode: "text",
  };
};

export interface QuickFindSubmission {
  filters: MemoFilter[];
  destination?: string;
}

const isUnscopedExplore = (pathname: string, search: string): boolean => {
  const route = resolveCollectionRoute(pathname);
  return route.pathname === ROUTES.EXPLORE && !route.spaceName && !getCollectionCreator(search);
};

export const resolveQuickFindSubmission = (
  pathname: string,
  query: string,
  currentFilters: MemoFilter[],
  mode: QuickFindMode,
  search = "",
  kind: QuickFindSearch = "words",
  searchAll = false,
): QuickFindSubmission => {
  if (searchAll && !isUnscopedExplore(pathname, search)) {
    const filters = buildQuickFindFilters(query, currentFilters, false, mode, kind);
    return {
      filters,
      destination: `${ROUTES.EXPLORE}${getFilterSearch(filters)}`,
    };
  }
  const routePolicy = getRouteActionPolicy(pathname, search);
  const filters = buildQuickFindFilters(query, currentFilters, routePolicy.searchScope !== "all", mode, kind);
  return {
    filters,
    destination: routePolicy.searchDestination
      ? `${routePolicy.searchDestination}${withCollectionCreator(getFilterSearch(filters), routePolicy.searchScope === "route-collection" ? getCollectionCreator(search) : undefined)}`
      : undefined,
  };
};

const getScopeLabel = (pathname: string, t: ReturnType<typeof useTranslate>) => {
  const routeKind = getSidebarRouteKind(pathname);
  if (routeKind === "archived") return t("common.archived");
  // A Space's timeline shares Explore's scope but is not the Explore page.
  if (routeKind === "explore" && !resolveCollectionRoute(pathname).spaceName) return t("common.explore");
  return t("common.memos");
};

const QuickFindDialog = () => {
  const t = useTranslate();
  const location = useLocation();
  const navigate = useNavigate();
  const currentUser = useCurrentUser();
  const { data: memoViews = [] } = useMemoViews(currentUser?.name);
  const { filters, setFilters, setMemoView, memoView } = useMemoFilterContext();
  const { duplicateSpaceTitles, selectedSpace, selectedSpaceName } = useSpaceContext();
  const { quickFindOpen, setQuickFindOpen } = useAppSidebar();
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<QuickFindMode>("text");
  const [autoFocusField, setAutoFocusField] = useState(true);
  const [searchAll, setSearchAll] = useState(true);
  // Whether the AI search row under the field is highlighted; Enter runs what is highlighted.
  const [aboutActive, setAboutActive] = useState(false);
  const { profile } = useInstance();
  const hintId = useId();
  const searchAllId = useId();
  const aboutListId = useId();
  const aboutOptionId = useId();
  const routePolicy = getRouteActionPolicy(location.pathname, location.search);
  const canToggleSearchAll =
    Boolean(currentUser) && routePolicy.searchScope !== "all" && !isUnscopedExplore(location.pathname, location.search);
  const effectiveSearchAll = canToggleSearchAll && searchAll;
  const searchAllLabel = t("search.search-scope", { scope: t("common.all") });
  const viewApplies = isMemoCollectionRoute(location.pathname);
  const selectedMemoView = viewApplies ? memoViews.find((item) => getMemoViewId(item.name) === memoView) : undefined;
  const lensLabel = selectedMemoView?.title || getScopeLabel(location.pathname, t);
  const selectedSpaceUid = selectedSpaceName ? extractSpaceUidFromName(selectedSpaceName) : "";
  const selectedSpaceUidDisplay = selectedSpaceName ? formatSpaceUidForDisplay(selectedSpaceName) : "";
  const showSelectedSpaceUid = selectedSpace ? duplicateSpaceTitles.has(selectedSpace.title) : Boolean(selectedSpaceName);
  const selectedSpaceLabel = `${selectedSpace?.title || t("space.current")}${
    showSelectedSpaceUid && selectedSpaceUid ? ` (${selectedSpaceUid})` : ""
  }`;
  const compactSelectedSpaceLabel = `${selectedSpace?.title || t("space.current")}${
    showSelectedSpaceUid && selectedSpaceUidDisplay ? ` (${selectedSpaceUidDisplay})` : ""
  }`;
  const scopedLabel = selectedSpaceName ? `${selectedSpaceLabel} · ${lensLabel}` : lensLabel;
  const compactScopedLabel = selectedSpaceName ? `${compactSelectedSpaceLabel} · ${lensLabel}` : lensLabel;
  const scopeLabel = effectiveSearchAll ? t("common.all") : scopedLabel;
  const compactScopeLabel = effectiveSearchAll ? t("common.all") : compactScopedLabel;

  useEffect(() => {
    if (!quickFindOpen) return;
    setAutoFocusField(true);
    setAboutActive(false);
    setSearchAll(true);
    const active = readQuickFindQuery(filters);
    setMode(active.mode);
    setQuery(active.query);
  }, [filters, quickFindOpen]);

  // The AI search is offered for a typed Text search, to a signed-in person, when the instance has it.
  const trimmedQuery = query.trim();
  // The field is a combobox only where the AI row can appear; otherwise it stays a plain text field.
  const offersAboutSearch = Boolean(currentUser && profile.aiFeatures?.semanticSearch && mode === "text");
  const canSearchAbout = offersAboutSearch && Boolean(trimmedQuery);
  const aboutHighlighted = canSearchAbout && aboutActive;

  const submitQuery = (kind: QuickFindSearch = "words") => {
    const submission = resolveQuickFindSubmission(location.pathname, query, filters, mode, location.search, kind, effectiveSearchAll);

    if (submission.destination) {
      setMemoView(undefined);
      navigate(submission.destination);
    } else {
      setFilters(submission.filters);
    }

    setQuickFindOpen(false);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    submitQuery(aboutHighlighted ? "about" : "words");
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    // The IME owns candidate selection and confirmation until composition ends.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    // The arrows move between the field (today's word search) and the AI search row under it.
    if (canSearchAbout && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setAboutActive(event.key === "ArrowDown");
      return;
    }
    // Shift+Enter inserts a newline in an expression; every other Enter submits.
    if (event.key !== "Enter" || (mode === "cel" && event.shiftKey)) return;
    event.preventDefault();
    submitQuery(aboutHighlighted ? "about" : "words");
  };

  const fieldProps = {
    autoFocus: autoFocusField,
    value: query,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setQuery(event.target.value);
      // New words start from the field again, so Enter keeps meaning today's search.
      setAboutActive(false);
    },
    onKeyDown: handleKeyDown,
  };

  return (
    <Dialog.Root open={quickFindOpen} onOpenChange={setQuickFindOpen}>
      {/* Anchored near the top, not centered, so switching modes grows the panel downward instead of shifting it. */}
      <Dialog.Popup
        variant="bare"
        sheet={false}
        className="w-lg self-start mt-[max(0px,calc(12vh-var(--mu-space-6)))] sm:mt-[max(0px,calc(16vh-var(--mu-space-6)))]"
      >
        <Dialog.Title className="mu-visually-hidden">{t("common.search")}</Dialog.Title>
        <Dialog.Description className="mu-visually-hidden">{t("search.search-scope", { scope: scopeLabel })}</Dialog.Description>
        <form onSubmit={handleSubmit}>
          <div className="flex items-center justify-between gap-3 border-b border-mu-line/50 px-4 py-2">
            <span className="min-w-0 truncate mu-caption text-mu-text-secondary" title={scopeLabel}>
              {compactScopeLabel}
            </span>
            <div className="flex shrink-0 items-center gap-3">
              {canToggleSearchAll && (
                <div className="flex items-center gap-1.5">
                  <Checkbox id={searchAllId} size="sm" checked={searchAll} onCheckedChange={(checked) => setSearchAll(Boolean(checked))} />
                  <label htmlFor={searchAllId} className="cursor-pointer mu-caption text-mu-text-secondary select-none">
                    {searchAllLabel}
                  </label>
                </div>
              )}
              <ToggleGroup
                size="sm"
                className="shrink-0"
                aria-label={t("search.mode")}
                value={[mode]}
                onValueChange={([next]: string[]) => next && setMode(next as QuickFindMode)}
                // Keyboard choices keep focus on the switch; clicking a mode focuses its field.
                onKeyDownCapture={() => setAutoFocusField(false)}
                onClickCapture={() => setAutoFocusField(true)}
              >
                {(["text", "cel"] as const).map((value) => (
                  <Toggle key={value} value={value}>
                    {value === "cel" ? t("search.expression-mode") : t("search.text")}
                  </Toggle>
                ))}
              </ToggleGroup>
            </div>
          </div>
          {mode === "cel" ? (
            <div className="space-y-3 p-4">
              <Textarea
                {...fieldProps}
                rows={3}
                className="field-sizing-fixed max-h-[40dvh] resize-y font-mono"
                placeholder={'"work" in tags && !content.contains("GitHub")'}
                aria-label={t("search.expression")}
                aria-describedby={hintId}
              />
              <div className="flex items-end justify-between gap-3">
                <div className="min-w-0 space-y-1 mu-caption text-mu-text-secondary">
                  <p id={hintId}>{t("search.keyboard-hint")}</p>
                  <a
                    href="https://usememos.com/docs/usage/shortcuts#filter-expression-syntax"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-block underline underline-offset-2 hover:text-mu-text"
                  >
                    {t("search.syntax-help")}
                  </a>
                </div>
                <Button variant="primary" type="submit" size="sm" className="shrink-0">
                  {t("common.search")}
                </Button>
              </div>
            </div>
          ) : (
            <div className={canSearchAbout ? "px-4 pt-3 pb-2" : "px-4 py-3"}>
              <Input
                {...fieldProps}
                {...(offersAboutSearch && {
                  role: "combobox",
                  "aria-expanded": canSearchAbout,
                  "aria-controls": canSearchAbout ? aboutListId : undefined,
                  "aria-activedescendant": aboutHighlighted ? aboutOptionId : undefined,
                  "aria-autocomplete": "none" as const,
                })}
                prefix={<SearchIcon />}
                placeholder={t("search.search-scope", { scope: compactScopeLabel })}
                aria-label={t("search.search-scope", { scope: scopeLabel })}
                suffix={
                  <Tooltip.Root>
                    <Tooltip.Trigger
                      render={
                        <Button type="submit" variant="ghost" size="sm" aria-label={t("common.search")} icon={<CornerDownLeftIcon />} />
                      }
                    />
                    <Tooltip.Popup>{t("common.search")}</Tooltip.Popup>
                  </Tooltip.Root>
                }
              />
            </div>
          )}
          {canSearchAbout && (
            <div id={aboutListId} role="listbox" aria-label={t("search.ai-search")} className="flex flex-col px-2 pb-2">
              {/* Picked with the arrows and Enter from the field, or with a click; it never takes focus from the field. */}
              <div
                id={aboutOptionId}
                role="option"
                aria-selected={aboutHighlighted}
                data-highlighted={aboutHighlighted ? "" : undefined}
                className="mu-menu-item mu-s-md cursor-default gap-2 pointer-coarse:min-h-11"
                onPointerMove={() => setAboutActive(true)}
                onPointerLeave={() => setAboutActive(false)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => submitQuery("about")}
              >
                <span className="min-w-0 truncate mu-body text-mu-text">{t("search.find-about", { query: trimmedQuery })}</span>
                <span className="flex shrink-0">
                  <Badge tone="outline">{t("search.ai-label")}</Badge>
                </span>
              </div>
            </div>
          )}
        </form>
      </Dialog.Popup>
    </Dialog.Root>
  );
};

export default QuickFindDialog;
