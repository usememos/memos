import { Button, buttonClasses } from "@usememos/ui";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { addMonths, formatMonthLabel, getPersianMonthAnchor, parseLocalDate } from "@/lib/calendar-utils";
import { useTranslate } from "@/utils/i18n";
import { CalendarLink } from "./CalendarLink";
import { buildCalendarPath } from "./paths";

export const PersianCalendarYear = ({ month, onSelect }: { month: string; onSelect: () => void }) => {
  const { i18n } = useTranslation();
  const t = useTranslate();
  const parts = new Intl.DateTimeFormat("en-u-ca-persian-nu-latn", { year: "numeric", month: "numeric" }).formatToParts(
    parseLocalDate(getPersianMonthAnchor(month))!,
  );
  const monthNumber = Number(parts.find((part) => part.type === "month")?.value);
  const [firstMonth, setFirstMonth] = useState(() => addMonths(month, 1 - monthNumber));
  const firstDate = parseLocalDate(getPersianMonthAnchor(firstMonth))!;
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
          onClick={() => setFirstMonth(addMonths(firstMonth, -12))}
        />
        <Button
          variant="ghost"
          size="sm"
          aria-label={t("calendar.next-year")}
          icon={<ChevronRightIcon className="rtl:rotate-180" />}
          onClick={() => setFirstMonth(addMonths(firstMonth, 12))}
        />
      </header>
      <div role="group" aria-label={year} className="grid grid-cols-3 gap-1">
        {Array.from({ length: 12 }, (_, index) => {
          const key = addMonths(firstMonth, index);
          return (
            <CalendarLink
              key={key}
              to={buildCalendarPath(key)}
              onClick={onSelect}
              aria-label={formatMonthLabel(key, i18n.language)}
              aria-current={key === month ? "true" : undefined}
              className={buttonClasses({ variant: "ghost", size: "md" })}
            >
              {parseLocalDate(getPersianMonthAnchor(key))!.toLocaleString(i18n.language, { calendar: "persian", month: "long" })}
            </CalendarLink>
          );
        })}
      </div>
    </div>
  );
};
