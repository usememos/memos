import { Badge, Button, Tooltip } from "@usememos/ui";
import { isEqual } from "lodash-es";
import {
  BookmarkIcon,
  CalendarIcon,
  CheckCircleIcon,
  CodeIcon,
  EyeIcon,
  HashIcon,
  ImageIcon,
  LinkIcon,
  type LucideIcon,
  MapPinIcon,
  PaperclipIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import MemoViewIcon from "@/components/MemoViewIcon";
import { useAppSidebar } from "@/contexts/AppSidebarContext";
import { type FilterFactor, getMemoFilterKey, type MemoFilter, useMemoFilterContext } from "@/contexts/MemoFilterContext";
import useCurrentUser from "@/hooks/useCurrentUser";
import { useMemoViews } from "@/hooks/useUserQueries";
import { formatDateLabel } from "@/lib/calendar-utils";
import { getMemoViewId, isMemoCollectionRoute } from "@/lib/memo-views";
import { cn } from "@/lib/utils";
import { useTranslate } from "@/utils/i18n";

interface FilterConfig {
  icon: LucideIcon;
  getLabel: (value: string, t: ReturnType<typeof useTranslate>, locale: string) => string;
  /** The chip shows a typed expression: monospace, wider, and clicking it reopens Quick Find to edit. */
  editableQuery?: boolean;
  /** Clicking the chip reopens Quick Find with its words, in the chip's normal type. */
  reopensQuickFind?: boolean;
  /** The chip marks results found through the instance's AI provider. */
  ai?: boolean;
}

const FILTER_CONFIGS: Record<FilterFactor, FilterConfig> = {
  tagSearch: {
    icon: HashIcon,
    getLabel: (value) => value,
  },
  visibility: {
    icon: EyeIcon,
    getLabel: (value) => value,
  },
  contentSearch: {
    icon: SearchIcon,
    getLabel: (value) => value,
  },
  celSearch: {
    icon: SearchIcon,
    getLabel: (value) => value,
    editableQuery: true,
  },
  aboutSearch: {
    icon: SearchIcon,
    getLabel: (value, t) => t("search.about-chip", { query: value }),
    reopensQuickFind: true,
    ai: true,
  },
  displayTime: {
    icon: CalendarIcon,
    getLabel: (value, _, locale) => formatDateLabel(value, locale),
  },
  pinned: {
    icon: BookmarkIcon,
    getLabel: (value) => value,
  },
  "property.hasLink": {
    icon: LinkIcon,
    getLabel: (_, t) => t("memo.filters.has-link"),
  },
  "property.hasTaskList": {
    icon: CheckCircleIcon,
    getLabel: (_, t) => t("memo.filters.has-task-list"),
  },
  "property.hasCode": {
    icon: CodeIcon,
    getLabel: (_, t) => t("memo.filters.has-code"),
  },
  "property.hasLocation": {
    icon: MapPinIcon,
    getLabel: (_, t) => t("memo.filters.has-location"),
  },
  "property.hasAttachments": {
    icon: PaperclipIcon,
    getLabel: (_, t) => t("memo.filters.has-attachments"),
  },
  "property.hasImage": {
    icon: ImageIcon,
    getLabel: (_, t) => t("memo.filters.has-image"),
  },
};

interface FilterChipProps {
  icon?: LucideIcon;
  customIcon?: ReactNode;
  label: string;
  onRemove: () => void;
  /** When set, the label is a button that edits the filter; the label is also shown in full as a tooltip. */
  onEdit?: { label: string; onClick: () => void };
  /** Sets the label in monospace, for a typed expression. */
  mono?: boolean;
  /** Marks a filter whose results come from the instance's AI provider. */
  ai?: boolean;
}

/** One chip for anything narrowing the list, so a view, a tag and a day are announced the same way. */
const FilterChip = ({ icon: Icon, customIcon, label, onRemove, onEdit, mono, ai }: FilterChipProps) => {
  const t = useTranslate();
  const body = (
    <>
      {customIcon ?? (Icon && <Icon className="mu-icon-sm text-mu-text-secondary shrink-0" />)}
      <span className={cn("text-mu-text/80 truncate", mono ? "font-mono mu-caption max-w-64" : "font-medium max-w-48")}>{label}</span>
      {ai && (
        <span className="flex shrink-0">
          <Badge tone="outline" size="xs">
            {t("search.ai-label")}
          </Badge>
        </span>
      )}
    </>
  );
  return (
    <div
      className={cn(
        "group inline-flex min-w-0 max-w-full items-center gap-1.5 h-7 px-2.5",
        "bg-mu-hover/50 hover:bg-mu-hover border border-mu-line/50 rounded-full mu-body transition-all duration-200",
      )}
    >
      {onEdit ? (
        <button
          type="button"
          onClick={onEdit.onClick}
          title={label}
          aria-label={onEdit.label}
          className="flex min-w-0 items-center gap-1.5"
        >
          {body}
        </button>
      ) : (
        body
      )}
      <span className="ml-0.5 -mr-1">
        <Tooltip.Root>
          <Tooltip.Trigger
            render={<Button variant="ghost" size="xs" onClick={onRemove} aria-label={t("memo.filters.remove")} icon={<XIcon />} />}
          />
          <Tooltip.Popup>{t("memo.filters.remove")}</Tooltip.Popup>
        </Tooltip.Root>
      </span>
    </div>
  );
};

const MemoFilters = ({ className }: { className?: string }) => {
  const t = useTranslate();
  const { i18n } = useTranslation();
  const location = useLocation();
  const currentUser = useCurrentUser();
  const { filters, memoView, removeFilter, setMemoView } = useMemoFilterContext();
  const { setQuickFindOpen } = useAppSidebar();
  // A remembered view only narrows the collection routes; elsewhere it is dormant and must not be echoed.
  const viewApplies = memoView !== undefined && isMemoCollectionRoute(location.pathname);
  const { data: memoViews = [] } = useMemoViews(viewApplies ? currentUser?.name : undefined);

  const handleRemoveFilter = (filter: MemoFilter) => {
    removeFilter((f: MemoFilter) => isEqual(f, filter));
  };

  const getFilterDisplayText = (filter: MemoFilter): string => {
    const config = FILTER_CONFIGS[filter.factor];
    if (!config) {
      return filter.value || filter.factor;
    }
    return config.getLabel(filter.value, t, i18n.language);
  };

  const viewChip = (() => {
    if (!viewApplies) return null;
    const view = memoViews.find((item) => getMemoViewId(item.name) === memoView);
    return view?.title
      ? {
          customIcon: <MemoViewIcon icon={view.icon} className="mu-icon-sm text-sm text-mu-text-secondary" />,
          label: view.title,
        }
      : null;
  })();

  if (filters.length === 0 && !viewChip) {
    return null;
  }

  return (
    <div className={cn("w-full flex flex-row justify-start items-center flex-wrap gap-2 print:hidden", className)}>
      {viewChip && <FilterChip customIcon={viewChip.customIcon} label={viewChip.label} onRemove={() => setMemoView(undefined)} />}
      {filters.map((filter) => (
        <FilterChip
          key={getMemoFilterKey(filter)}
          icon={FILTER_CONFIGS[filter.factor]?.icon}
          label={getFilterDisplayText(filter)}
          onRemove={() => handleRemoveFilter(filter)}
          onEdit={
            FILTER_CONFIGS[filter.factor]?.editableQuery || FILTER_CONFIGS[filter.factor]?.reopensQuickFind
              ? { label: t("search.edit-query"), onClick: () => setQuickFindOpen(true) }
              : undefined
          }
          mono={FILTER_CONFIGS[filter.factor]?.editableQuery}
          ai={FILTER_CONFIGS[filter.factor]?.ai}
        />
      ))}
    </div>
  );
};

MemoFilters.displayName = "MemoFilters";

export default MemoFilters;
