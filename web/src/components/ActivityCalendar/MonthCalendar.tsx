import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useInstance } from "@/contexts/InstanceContext";
import { getToday } from "@/lib/calendar-utils";
import { cn } from "@/lib/utils";
import { useTranslate } from "@/utils/i18n";
import { CalendarCell } from "./CalendarCell";
import { rotateWeekdays, useMonthDays } from "./monthDays";
import type { MonthCalendarProps } from "./types";
import { calculateMaxCount, getTooltipText } from "./utils";

/**
 * Seven 28px columns, the sidebar's one control height, so day cells land on whole pixels; the
 * leftover width goes into the column gaps, which keeps the first and last columns on the rails.
 */
const CALENDAR_GRID_CLASSES = "grid grid-cols-[repeat(7,28px)] justify-between gap-y-1";
/** Narrow weekdays: the 11px caption in muted ink inside their 20px row, a step below the day numbers they head. */
const WEEKDAY_LABEL_CLASSES = "mu-caption-xs text-mu-text-secondary";

/** Localized weekday labels starting on the instance's first day of the week. */
export const useWeekdayLabels = (weekStartDayOffset: number) => {
  const t = useTranslate();
  return useMemo(
    () =>
      rotateWeekdays(
        [
          t("common.days.sun"),
          t("common.days.mon"),
          t("common.days.tue"),
          t("common.days.wed"),
          t("common.days.thu"),
          t("common.days.fri"),
          t("common.days.sat"),
        ],
        weekStartDayOffset,
      ),
    [t, weekStartDayOffset],
  );
};

export const MonthCalendar = memo(({ month, data, selectedDate, onClick, timeBasis = "create_time" }: MonthCalendarProps) => {
  const t = useTranslate();
  const { i18n } = useTranslation();
  const { generalSetting } = useInstance();
  // Date-only ISO strings parse at midnight UTC. Format them in UTC to keep the grid's weekday.
  const weekday = useMemo(() => new Intl.DateTimeFormat(i18n.language, { weekday: "narrow", timeZone: "UTC" }), [i18n.language]);
  const maxCount = useMemo(() => calculateMaxCount(data), [data]);
  const days = useMonthDays({
    month,
    data,
    weekStartDayOffset: generalSetting.weekStartDayOffset,
    today: getToday(),
    selectedDate,
  });

  return (
    <div className="flex flex-col" role="group" aria-label={t("common.calendar-for-month", { month })}>
      {/* Every day button already announces its full date, so the labels are decoration. */}
      <div className={cn("mb-1", CALENDAR_GRID_CLASSES)} aria-hidden="true">
        {days.slice(0, 7).map(({ date }) => (
          <div key={date} className={cn("flex h-5 items-center justify-center", WEEKDAY_LABEL_CLASSES)}>
            {weekday.format(new Date(date))}
          </div>
        ))}
      </div>

      <div className={CALENDAR_GRID_CLASSES}>
        {days.map((day) => (
          <CalendarCell
            key={day.date}
            day={day}
            maxCount={maxCount}
            tooltipText={getTooltipText(day.count, day.date, t, timeBasis)}
            onClick={onClick}
          />
        ))}
      </div>
    </div>
  );
});

MonthCalendar.displayName = "MonthCalendar";
