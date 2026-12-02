import { useDirection } from "@base-ui/react/direction-provider";
import { buttonClasses } from "@usememos/ui";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, type PointerEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { getTooltipText } from "@/components/ActivityCalendar";
import OfflineUnavailable from "@/components/OfflineUnavailable";
import MemoListError from "@/components/PagedMemoList/MemoListError";
import { useInstance } from "@/contexts/InstanceContext";
import type { FilteredMemoStats } from "@/hooks/useFilteredMemoStats";
import { useReachability } from "@/hooks/useReachability";
import { cn } from "@/lib/utils";
import { useTranslate } from "@/utils/i18n";
import { CalendarLink } from "./CalendarLink";
import { buildCalendarPath, buildMonthKey } from "./paths";

const daySquare = (x: number, y: number) => `M${x + 1} ${y}h8q1 0 1 1v8q0 1-1 1h-8q-1 0-1-1v-8q0-1 1-1z`;

/** A few paths per month keep the heatmaps out of the tab order and bound their DOM size. */
const buildYearMonths = (year: number, weekStart: number, counts: Record<string, number>, locale: string, today: string) => {
  const formatter = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { calendar: "gregory", ...options });
  const fullName = formatter({ month: "long", year: "numeric" });
  const monthName = formatter({ month: "long" });
  return Array.from({ length: 12 }, (_, index) => {
    const first = new Date(year, index, 1);
    const key = buildMonthKey(year, index + 1);
    const offset = (first.getDay() - weekStart + 7) % 7;
    const days = new Date(year, index + 1, 0).getDate();
    const height = Math.ceil((offset + days) / 7) * 12;
    let empty = "";
    let active = "";
    let current = "";
    let total = 0;
    for (let day = 1; day <= days; day++) {
      const cell = offset + day - 1;
      const x = (cell % 7) * 12;
      const y = Math.floor(cell / 7) * 12;
      const date = `${key}-${String(day).padStart(2, "0")}`;
      const count = counts[date] ?? 0;
      total += count;
      if (date === today) {
        current = daySquare(x, y);
      } else if (count > 0) {
        active += daySquare(x, y);
      } else {
        empty += `M${x + 3} ${y + 5}a2 2 0 1 0 4 0a2 2 0 1 0 -4 0`;
      }
    }
    return { key, label: monthName.format(first), fullLabel: fullName.format(first), height, empty, active, current, total };
  });
};

const clearTouchPress = (event: PointerEvent<HTMLAnchorElement>) => {
  delete event.currentTarget.dataset.touchPressed;
};

const touchPressHandlers = {
  onPointerDown(event: PointerEvent<HTMLAnchorElement>) {
    if (event.pointerType === "touch" && event.isPrimary) event.currentTarget.dataset.touchPressed = "";
  },
  onPointerUp: clearTouchPress,
  onPointerCancel: clearTouchPress,
};

const yearArrowClass = cn(
  buttonClasses({ variant: "ghost", size: "sm", iconOnly: true }),
  "relative data-touch-pressed:bg-mu-hover pointer-coarse:m-2.5 pointer-coarse:after:absolute pointer-coarse:after:left-1/2 pointer-coarse:after:top-1/2 pointer-coarse:after:size-11 pointer-coarse:after:-translate-1/2",
);

export interface CalendarYearProps {
  year: string;
  /** `YYYY-MM` shown behind the picker. */
  month: string;
  /** `YYYY-MM-DD`; its square is drawn in the primary color, as the month grid draws today. */
  today: string;
  stats: FilteredMemoStats;
}

export const CalendarYear = ({ year, month, today, stats }: CalendarYearProps) => {
  const direction = useDirection();
  const navigate = useNavigate();
  const [focusedMonth, setFocusedMonth] = useState(month);
  const tabStop = focusedMonth.startsWith(year) ? focusedMonth : month.startsWith(year) ? month : `${year}-01`;
  const { i18n } = useTranslation();
  const t = useTranslate();
  const { generalSetting } = useInstance();
  const { state } = useLocation();
  const offline = useReachability() === "unreachable";
  const unavailable = !stats.hasData && offline;
  const pending = !stats.hasData && !stats.error && !unavailable;
  const yearNumber = Number(year);
  const months = useMemo(
    () => buildYearMonths(yearNumber, generalSetting.weekStartDayOffset, stats.statistics.activityStats, i18n.language, today),
    [yearNumber, generalSetting.weekStartDayOffset, stats.statistics.activityStats, i18n.language, today],
  );
  const moveMonthFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !(event.target instanceof HTMLAnchorElement)) return;
    const links = Array.from(event.currentTarget.querySelectorAll("a"));
    const index = links.indexOf(event.target);
    const step = direction === "rtl" ? -1 : 1;
    let next: number;
    switch (event.key) {
      case "ArrowRight":
        next = index + step;
        break;
      case "ArrowLeft":
        next = index - step;
        break;
      case "ArrowUp":
      case "ArrowDown": {
        const columns = getComputedStyle(event.currentTarget).gridTemplateColumns.split(" ").length;
        next = index + (event.key === "ArrowUp" ? -columns : columns);
        break;
      }
      case "Home":
        next = 0;
        break;
      case "End":
        next = links.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    links[next]?.focus();
  };
  // The shown month is the entry the picker opened from: step back to it, open day included,
  // rather than stack a copy. Modified clicks keep the link's own behavior.
  const returnToOrigin = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    navigate(-1);
  };
  const yearArrow = (targetYear: number, label: string, Icon: typeof ChevronLeftIcon) => (
    <CalendarLink
      replace
      preventScrollReset
      state={{ ...state, calendarMonth: month }}
      to={buildCalendarPath(String(targetYear).padStart(4, "0"))}
      aria-label={label}
      className={yearArrowClass}
      {...touchPressHandlers}
    >
      <Icon className="mu-icon-sm rtl:rotate-180" />
    </CalendarLink>
  );
  return (
    <div className="w-full">
      <header className="sticky top-0 z-1 flex items-center gap-1 bg-mu-surface px-4 pt-2 pb-1">
        <h2 aria-live="polite" className="ps-2 mu-heading tabular-nums">
          {year}
        </h2>
        <div className="me-auto min-w-0">
          {pending && (
            <span role="status" className="block truncate ps-2 mu-caption text-mu-text-secondary">
              {t("editor.blocks.loading")}
            </span>
          )}
        </div>
        {yearNumber > 100 && yearArrow(yearNumber - 1, t("calendar.previous-year"), ChevronLeftIcon)}
        {yearNumber < 9999 && yearArrow(yearNumber + 1, t("calendar.next-year"), ChevronRightIcon)}
      </header>
      {unavailable ? <OfflineUnavailable /> : stats.error && <MemoListError error={stats.error} onRetry={stats.refetch} />}
      <div
        role="group"
        aria-label={year}
        onKeyDown={moveMonthFocus}
        aria-busy={pending}
        className="grid grid-cols-2 items-start gap-1.5 px-4 pb-2 min-[351px]:grid-cols-3 min-[541px]:grid-cols-4"
      >
        {months.map(({ key, label, fullLabel, height, active, empty, current, total }) => (
          <CalendarLink
            key={key}
            replace
            to={buildCalendarPath(key, key === month ? state?.calendarDate : undefined)}
            onClick={key === month && state?.calendarOrigin ? returnToOrigin : undefined}
            aria-label={getTooltipText(stats.hasData ? total : 0, fullLabel, t, stats.statistics.timeBasis)}
            aria-current={key === month ? "true" : undefined}
            tabIndex={key === tabStop ? 0 : -1}
            onFocus={() => setFocusedMonth(key)}
            {...touchPressHandlers}
            className={cn(
              "flex w-full min-w-0 max-w-28 scroll-mt-14 flex-col items-start gap-1 rounded-mu-md p-[7px]",
              "border border-transparent mu-focus focus-visible:border-mu-focus",
              (!stats.hasData || !total) && "text-mu-text-secondary",
              "pointer-fine:hover:not-active:bg-mu-hover/65 pointer-fine:hover:text-mu-text active:bg-mu-hover active:text-mu-text data-touch-pressed:bg-mu-hover data-touch-pressed:text-mu-text focus-visible:text-mu-text",
            )}
          >
            <span className="flex max-w-full items-center gap-1 mu-label">
              <span className="truncate">{label}</span>
              {key === month && <CheckIcon aria-hidden="true" className="mu-icon-xs shrink-0" />}
            </span>
            <svg width="84" height={height} viewBox={`0 0 84 ${height}`} aria-hidden="true" className="h-auto w-full rtl:-scale-x-100">
              {stats.hasData && (
                <>
                  {/* `edge`, not `line`: in dark colors `line` is the hover fill, and the dots would vanish under it. */}
                  <path d={empty} className="fill-mu-edge" />
                  <path d={active} className="fill-mu-text-secondary" />
                </>
              )}
              {current && <path d={current} className="fill-mu-primary" />}
            </svg>
          </CalendarLink>
        ))}
      </div>
    </div>
  );
};
