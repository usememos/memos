import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useInstance } from "@/contexts/InstanceContext";
import { formatDayLabel, getToday, usesPersianCalendar } from "@/lib/calendar-utils";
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
/** Weekday initials: the 11px caption in muted ink inside their 20px row, a step below the day numbers they head. */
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
  const persian = usesPersianCalendar(i18n.language);
  const weekStart = persian ? 6 : generalSetting.weekStartDayOffset;
  const weekDays = useWeekdayLabels(weekStart);
  const maxCount = useMemo(() => calculateMaxCount(data), [data]);
  const days = useMonthDays({
    month,
    data,
    weekStartDayOffset: weekStart,
    today: getToday(),
    selectedDate,
    persian,
  });

  return (
    <div className="flex flex-col" role="group" aria-label={t("common.calendar-for-month", { month })}>
      {/* Every day button already announces its full date, so the initials are decoration. */}
      <div className={cn("mb-1", CALENDAR_GRID_CLASSES)} aria-hidden="true">
        {weekDays.map((label, index) => (
          <div key={index} className={cn("flex h-5 items-center justify-center", WEEKDAY_LABEL_CLASSES)}>
            {Array.from(label)[0]}
          </div>
        ))}
      </div>

      <div className={CALENDAR_GRID_CLASSES}>
        {days.map((day) => (
          <CalendarCell
            key={day.date}
            day={day}
            maxCount={maxCount}
            tooltipText={getTooltipText(day.count, persian ? formatDayLabel(day.date, i18n.language) : day.date, t, timeBasis)}
            onClick={onClick}
          />
        ))}
      </div>
    </div>
  );
});

MonthCalendar.displayName = "MonthCalendar";
