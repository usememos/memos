import { Button, Field, Input, Popover } from "@usememos/ui";
import dayjs from "dayjs";
import { ChevronLeftIcon, ChevronRightIcon, Clock3Icon } from "lucide-react";
import { useRef, useState } from "react";
import { useWeekdayLabels } from "@/components/ActivityCalendar/MonthCalendar";
import { buildMonthDays } from "@/components/ActivityCalendar/monthDays";
import { MEMO_TIME_CONTROL_CLASSES } from "@/components/MemoView/constants";
import { useInstance } from "@/contexts/InstanceContext";
import i18n from "@/i18n";
import {
  addMonths,
  formatDayLabel,
  formatMonthLabel,
  getToday,
  ISO_DATE_FORMAT,
  MONTH_DATE_FORMAT,
  parseLocalDate,
} from "@/lib/calendar-utils";
import { cn } from "@/lib/utils";
import { useTranslate } from "@/utils/i18n";
import { useEditorContext, useEditorSelector } from "../state";

function timeLabel(time: Date | undefined, dayOnly: boolean) {
  if (!time) {
    const now = new Intl.RelativeTimeFormat(i18n.language, { numeric: "auto" }).format(0, "second");
    return now.charAt(0).toLocaleUpperCase(i18n.language) + now.slice(1);
  }
  return time.toLocaleString(i18n.language, {
    year: time.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    month: "short",
    day: "numeric",
    hour: dayOnly ? undefined : "numeric",
    minute: dayOnly ? undefined : "2-digit",
  });
}

export function DraftTime({ defaultCreateTime, onCommit }: { defaultCreateTime?: Date; onCommit: () => void }) {
  const t = useTranslate();
  const { actions, dispatch } = useEditorContext();
  const time = useEditorSelector((s) => s.timestamps.createTime);
  const saving = useEditorSelector((s) => s.ui.isLoading.saving);
  const [open, setOpen] = useState(false);
  const portal = useRef<HTMLDivElement>(null);
  const selectedDay = useRef<HTMLButtonElement>(null);
  const committed = useRef(false);
  const dayOnly = time === defaultCreateTime;
  const commit = (value?: Date) => {
    // A new memo has a single timestamp, including when a timeline sorts by update time.
    dispatch(actions.setTimestamps({ createTime: value, updateTime: value }));
    committed.current = true;
    setOpen(false);
    onCommit();
  };
  return (
    <Popover.Root
      modal
      open={open}
      onOpenChange={(next) => {
        if (next) committed.current = false;
        setOpen(next);
      }}
    >
      <Popover.Trigger
        render={
          <button
            type="button"
            disabled={saving}
            title={t("editor.set-time")}
            className={cn(MEMO_TIME_CONTROL_CLASSES, "-mx-1.5 px-1.5 h-7 hover:bg-mu-hover data-popup-open:bg-mu-hover")}
          />
        }
      >
        {timeLabel(time, dayOnly)}
      </Popover.Trigger>
      {/* Keep the picker's modal backdrop above the editor backdrop. Otherwise
          the same outside click dismisses both surfaces. */}
      <div ref={portal} className="contents" />
      <Popover.Popup
        container={portal}
        align="start"
        aria-label={t("editor.set-time")}
        className="w-[min(18.25rem,100vw-1.5rem)] p-3"
        initialFocus={selectedDay}
        finalFocus={() => !committed.current}
      >
        <TimePicker ref={selectedDay} value={time} dayOnly={dayOnly} onCommit={commit} />
      </Popover.Popup>
    </Popover.Root>
  );
}

// All edits stay local to this popup until the user confirms them.
function TimePicker({
  ref: current,
  value,
  dayOnly,
  onCommit,
}: {
  ref: React.RefObject<HTMLButtonElement | null>;
  value?: Date;
  dayOnly: boolean;
  onCommit: (time?: Date) => void;
}) {
  const t = useTranslate();
  const { generalSetting } = useInstance();
  const weekStartDayOffset = generalSetting.weekStartDayOffset;
  const labels = useWeekdayLabels(weekStartDayOffset);
  const [selected, setSelected] = useState(() => dayjs(value).format(ISO_DATE_FORMAT));
  const [month, setMonth] = useState(() => dayjs(value).format(MONTH_DATE_FORMAT));
  const [time, setTime] = useState(() => dayjs(dayOnly ? undefined : value).format("HH:mm"));
  const [changed, setChanged] = useState(false);
  const today = getToday();
  const days = buildMonthDays({ month, data: {}, weekStartDayOffset, today, selectedDate: selected });
  const date = parseLocalDate(selected);
  const [hours, minutes] = time.split(":").map(Number);
  date?.setHours(hours, minutes, 0, 0);
  const valid = date && date.getHours() === hours && date.getMinutes() === minutes;
  const choose = (day: string) => {
    setSelected(day);
    setMonth(day.slice(0, 7));
    setChanged(true);
  };
  const step: Record<string, number> = { ArrowUp: -7, ArrowDown: 7, ArrowLeft: -1, ArrowRight: 1 };
  const tabStop = days.find((day) => day.isSelected) ?? days.find((day) => day.isCurrentMonth);
  return (
    <div className="flex flex-col gap-2 tabular-nums">
      <div className="mu-compact flex items-center ps-1.5">
        <span className="mu-label grow" aria-live="polite">
          {formatMonthLabel(month, i18n.language)}
        </span>
        <Button
          variant="ghost"
          icon={<ChevronLeftIcon className="rtl:rotate-180" />}
          aria-label={t("common.previous-month")}
          onClick={() => setMonth(addMonths(month, -1))}
        />
        <Button
          variant="ghost"
          icon={<ChevronRightIcon className="rtl:rotate-180" />}
          aria-label={t("common.next-month")}
          onClick={() => setMonth(addMonths(month, 1))}
        />
      </div>
      <div className="grid grid-cols-7 justify-items-center gap-y-0.5">
        {labels.map((label, index) => (
          <span
            key={index}
            aria-hidden
            title={label}
            className="h-6 max-w-full truncate content-center mu-caption-xs text-mu-text-secondary"
          >
            {label}
          </span>
        ))}
        {days.map((day) => (
          <button
            key={day.date}
            type="button"
            aria-pressed={day.isSelected}
            aria-current={day.isToday ? "date" : undefined}
            aria-label={formatDayLabel(day.date, i18n.language)}
            tabIndex={day === tabStop ? 0 : -1}
            ref={day === tabStop ? current : null}
            className={cn(
              "mu-focus mu-body size-8 max-w-full rounded-mu-md border border-transparent hover:bg-mu-hover",
              !day.isCurrentMonth && "text-mu-text-secondary",
              day.isToday && "border-mu-edge",
              day.isSelected && "bg-mu-primary text-mu-on-primary hover:bg-mu-primary",
            )}
            onClick={() => choose(day.date)}
            onKeyDown={(event) => {
              const delta = step[event.key];
              if (!delta) return;
              event.preventDefault();
              const rtl = Math.abs(delta) === 1 && getComputedStyle(event.currentTarget).direction === "rtl";
              choose(
                dayjs(day.date)
                  .add(rtl ? -delta : delta, "day")
                  .format(ISO_DATE_FORMAT),
              );
              requestAnimationFrame(() => current.current?.focus());
            }}
          >
            {day.label}
          </button>
        ))}
      </div>
      <Field.Root invalid={!valid} className="border-t border-mu-line pt-2">
        <div className="flex items-center justify-between gap-2 ps-1.5">
          <Field.Label className="flex items-center gap-1.5">
            <Clock3Icon className="mu-icon text-mu-text-secondary" />
            {t("editor.time")}
          </Field.Label>
          <div className="w-30 shrink-0">
            <Input
              type="time"
              className="[&::-webkit-calendar-picker-indicator]:hidden"
              value={time}
              aria-invalid={!valid}
              onChange={(e) => {
                setTime(e.target.value);
                setChanged(true);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (valid && changed) onCommit(date);
                }
              }}
            />
          </div>
        </div>
        {!valid && <Field.Error>{t("editor.invalid-time")}</Field.Error>}
      </Field.Root>
      <div className="flex flex-wrap items-center justify-between gap-1">
        {value ? (
          <Button variant="ghost" onClick={() => onCommit()}>
            {t("editor.reset-time")}
          </Button>
        ) : (
          <Button variant="ghost" onClick={() => choose(today)}>
            {t("common.today")}
          </Button>
        )}
        <Button variant="primary" disabled={!changed || !valid} onClick={() => onCommit(date)}>
          {t("editor.set-time")}
        </Button>
      </div>
    </div>
  );
}
