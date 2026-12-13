import { Tooltip } from "@usememos/ui";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { getChipClassName } from "./cellStyles";
import type { CalendarDayCell } from "./types";

export interface CalendarCellProps {
  day: CalendarDayCell;
  maxCount: number;
  tooltipText: string;
  onClick?: (date: string) => void;
}

/** The cell spans its whole column and takes the pointer; the chip inside it carries the fill. */
const CELL_CLASSES = "group/day flex w-full items-center justify-center select-none";

export const CalendarCell = memo(({ day, maxCount, tooltipText, onClick }: CalendarCellProps) => {
  const { i18n } = useTranslation();
  const label = day.label.toLocaleString(i18n.language);
  const isInteractive = Boolean(onClick);

  if (!day.isCurrentMonth) {
    return (
      <div className={cn(CELL_CLASSES, "cursor-default")}>
        <span className={getChipClassName(day, maxCount, false)}>{label}</span>
      </div>
    );
  }

  const button = (
    <button
      type="button"
      onClick={() => onClick?.(day.date)}
      tabIndex={isInteractive ? 0 : -1}
      aria-label={day.isSelected ? `${tooltipText} (selected)` : tooltipText}
      aria-current={day.isToday ? "date" : undefined}
      aria-disabled={!isInteractive}
      className={cn(CELL_CLASSES, "p-0 focus-visible:outline-none", isInteractive ? "cursor-pointer" : "cursor-default")}
    >
      <span className={getChipClassName(day, maxCount, isInteractive)}>{label}</span>
    </button>
  );

  if (day.count === 0) {
    return button;
  }

  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={button} />
      <Tooltip.Popup side="top">
        <p>{tooltipText}</p>
      </Tooltip.Popup>
    </Tooltip.Root>
  );
});

CalendarCell.displayName = "CalendarCell";
