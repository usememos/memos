import { Button, buttonClasses } from "@usememos/ui";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { getPersianMonthAnchor, parseLocalDate } from "@/lib/calendar-utils";
import { useTranslate } from "@/utils/i18n";
import { CalendarLink } from "./CalendarLink";
import { buildCalendarPath, buildMonthKey } from "./paths";

const shiftMonth = (date: Date, count: number): Date => {
  const result = new Date(date);
  result.setMonth(result.getMonth() + count);
  return result;
};

const isSupportedMonth = (date: Date): boolean => date.getFullYear() >= 100 && date.getFullYear() <= 9999;

export const PersianCalendarYear = ({ month, onSelect }: { month: string; onSelect: () => void }) => {
  const { i18n } = useTranslation();
  const t = useTranslate();
  const parts = new Intl.DateTimeFormat("en-u-ca-persian-nu-latn", { year: "numeric", month: "numeric" }).formatToParts(
    parseLocalDate(getPersianMonthAnchor(month))!,
  );
  const monthNumber = Number(parts.find((part) => part.type === "month")?.value);
  const [firstDate, setFirstDate] = useState(() => shiftMonth(parseLocalDate(getPersianMonthAnchor(month))!, 1 - monthNumber));
  const year = new Intl.DateTimeFormat(i18n.language, { calendar: "persian", year: "numeric" }).format(firstDate);

  return (
    <div className="w-full p-4">
      <header className="mb-2 flex items-center gap-1">
        <h2 className="me-auto mu-heading tabular-nums">{year}</h2>
        <Button
          variant="ghost"
          size="sm"
          aria-label={t("calendar.previous-year")}
          icon={<ChevronLeftIcon className="rtl:rotate-180" />}
          disabled={!isSupportedMonth(shiftMonth(firstDate, -1))}
          onClick={() => setFirstDate(shiftMonth(firstDate, -12))}
        />
        <Button
          variant="ghost"
          size="sm"
          aria-label={t("calendar.next-year")}
          icon={<ChevronRightIcon className="rtl:rotate-180" />}
          disabled={!isSupportedMonth(shiftMonth(firstDate, 12))}
          onClick={() => setFirstDate(shiftMonth(firstDate, 12))}
        />
      </header>
      <div role="group" aria-label={year} className="grid grid-cols-3 gap-1">
        {Array.from({ length: 12 }, (_, index) => {
          const date = shiftMonth(firstDate, index);
          if (!isSupportedMonth(date)) return null;
          const key = buildMonthKey(date.getFullYear(), date.getMonth() + 1);
          return (
            <CalendarLink
              key={key}
              to={buildCalendarPath(key)}
              onClick={onSelect}
              aria-label={date.toLocaleString(i18n.language, { calendar: "persian", year: "numeric", month: "long" })}
              aria-current={key === month ? "true" : undefined}
              className={buttonClasses({ variant: "ghost", size: "md" })}
            >
              {date.toLocaleString(i18n.language, { calendar: "persian", month: "long" })}
            </CalendarLink>
          );
        })}
      </div>
    </div>
  );
};
