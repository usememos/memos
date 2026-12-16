import { buttonClasses, Popover, Toggle } from "@usememos/ui";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { FilteredMemoStats } from "@/hooks/useFilteredMemoStats";
import { addMonths, getPersianMonthKey } from "@/lib/calendar-utils";
import { cn } from "@/lib/utils";
import { collectionPathForLocation } from "@/router/routes";
import { useTranslate } from "@/utils/i18n";
import { CalendarLink } from "./CalendarLink";
import { CalendarYear } from "./CalendarYear";
import { PersianCalendarYear } from "./PersianCalendarYear";
import { buildCalendarPath, getMonthOfDate } from "./paths";

export interface CalendarHeaderProps {
  month: string;
  monthLabel: string;
  stats: FilteredMemoStats;
  pickerYear?: string;
  date?: string;
  /** `YYYY-MM-DD` */
  today: string;
  /** `YYYY-MM-DD` of the day being shown, whether the URL names it or the layout defaulted to it. */
  activeDate?: string;
  /** Whether the shown day can be dismissed: a panel or sheet can, the phone's inline list cannot. */
  closable: boolean;
  /**
   * Control size, chosen by the layout's width and never by input type: the compact phone grid
   * leaves the header its full row, so it takes the default 32px controls there.
   */
  size?: "sm" | "md";
  persian?: boolean;
}

/**
 * Where "Today" goes: from another month it returns to this month; within this month it opens
 * today, and where the day can be dismissed a second press closes it again. On phones a day is
 * always shown, so Today simply keeps today selected and reads as pressed while it is.
 */
export const getTodayPath = (month: string, activeDate: string | undefined, today: string, closable: boolean): string => {
  const currentMonth = getMonthOfDate(today);
  if (month !== currentMonth) return buildCalendarPath(currentMonth);
  return closable && activeDate === today ? buildCalendarPath(currentMonth) : buildCalendarPath(currentMonth, today);
};

export const CalendarHeader = ({
  month,
  monthLabel,
  today,
  activeDate,
  closable,
  size = "sm",
  stats,
  pickerYear,
  date,
  persian = false,
}: CalendarHeaderProps) => {
  const t = useTranslate();
  const navigate = useNavigate();
  const { pathname, search, state } = useLocation();
  const popupRef = useRef<HTMLDivElement>(null);
  // The popup stays mounted while it animates closed, after the URL has dropped the year.
  const [lastPickerYear, setLastPickerYear] = useState(pickerYear);
  const [persianPickerOpen, setPersianPickerOpen] = useState(false);
  if (pickerYear && pickerYear !== lastPickerYear) setLastPickerYear(pickerYear);
  const todayOpen = activeDate === today;
  const iconControlClassName = buttonClasses({ variant: "ghost", size, iconOnly: true });

  return (
    // The title's text starts on the grid's text axis (the grid's border, the cell's border and
    // its padding); the month controls sit at the trailing edge so they never move as the title's
    // width changes. Below sm the cells pad less, so the title steps out to stay on their axis.
    <header className="-ms-1 flex h-9 shrink-0 items-center sm:ms-0 sm:ps-0.5">
      <h1 className="min-w-0">
        {/* Modal: closing steps back through history, which a click on a link outside would race. */}
        {persian ? (
          <Popover.Root
            open={Boolean(pickerYear) || persianPickerOpen}
            onOpenChange={(open) => {
              setPersianPickerOpen(open);
              if (!open && pickerYear) {
                navigate(
                  { pathname: collectionPathForLocation(buildCalendarPath(month), pathname), search },
                  { replace: true, preventScrollReset: true },
                );
              }
            }}
          >
            <Popover.Trigger
              aria-label={`${monthLabel}, ${t("calendar.select-month")}`}
              className={cn(buttonClasses({ variant: "ghost", size: "md" }), "max-w-full mu-heading text-mu-text")}
            >
              <span className="mu-button-label">{monthLabel}</span>
              <ChevronDownIcon aria-hidden="true" className="mu-icon shrink-0" />
            </Popover.Trigger>
            <Popover.Popup
              align="start"
              aria-label={t("calendar.select-month")}
              className="w-[30rem] max-w-[calc(100vw-1.5rem)] max-h-(--available-height) overflow-auto overscroll-contain p-0"
            >
              <PersianCalendarYear key={month} month={month} onSelect={() => setPersianPickerOpen(false)} />
            </Popover.Popup>
          </Popover.Root>
        ) : (
          <Popover.Root
            modal
            open={Boolean(pickerYear)}
            onOpenChange={(open) => {
              if (!open && state?.calendarOrigin) {
                navigate(-1);
                return;
              }
              const path = buildCalendarPath(open ? month.slice(0, 4) : month, open ? undefined : date);
              navigate(
                { pathname: collectionPathForLocation(path, pathname), search },
                {
                  replace: !open,
                  preventScrollReset: true,
                  state: open ? { calendarOrigin: true, calendarMonth: month, calendarDate: date } : null,
                },
              );
            }}
          >
            <Popover.Trigger
              aria-label={`${monthLabel}, ${t("calendar.select-month")}`}
              className={cn(buttonClasses({ variant: "ghost", size: "md" }), "max-w-full mu-heading text-mu-text")}
            >
              {/* The package's label class: it truncates, and gives the icon side its 2px less padding. */}
              <span className="mu-button-label">{monthLabel}</span>
              <ChevronDownIcon aria-hidden="true" className="mu-icon shrink-0" />
            </Popover.Trigger>
            <Popover.Popup
              ref={popupRef}
              initialFocus={(input) =>
                input === "keyboard" ? popupRef.current?.querySelector<HTMLAnchorElement>('a[tabindex="0"]') : popupRef.current
              }
              align="start"
              aria-label={t("calendar.select-month")}
              className="w-[30rem] max-w-[calc(100vw-1.5rem)] max-h-(--available-height) overflow-auto overscroll-contain p-0"
            >
              <CalendarYear year={pickerYear ?? lastPickerYear ?? month.slice(0, 4)} month={month} today={today} stats={stats} />
            </Popover.Popup>
          </Popover.Root>
        )}
      </h1>
      <div className="ms-auto flex items-center gap-1 md:gap-0.5">
        <CalendarLink to={buildCalendarPath(addMonths(month, -1))} aria-label={t("common.previous-month")} className={iconControlClassName}>
          <ChevronLeftIcon className="mu-icon rtl:rotate-180" />
        </CalendarLink>
        <CalendarLink to={buildCalendarPath(addMonths(month, 1))} aria-label={t("common.next-month")} className={iconControlClassName}>
          <ChevronRightIcon className="mu-icon rtl:rotate-180" />
        </CalendarLink>
        {/* Today stays pressed while today is the shown day, so it is a Toggle that navigates;
            the search keeps the filter query. */}
        <Toggle
          size={size}
          pressed={todayOpen}
          className="ms-1.5"
          onPressedChange={() =>
            navigate({
              pathname: collectionPathForLocation(
                persian
                  ? month !== getPersianMonthKey(today) || (closable && activeDate === today)
                    ? buildCalendarPath(getPersianMonthKey(today))
                    : buildCalendarPath(getMonthOfDate(today), today)
                  : getTodayPath(month, activeDate, today, closable),
                pathname,
              ),
              search,
            })
          }
        >
          {t("common.today")}
        </Toggle>
      </div>
    </header>
  );
};
