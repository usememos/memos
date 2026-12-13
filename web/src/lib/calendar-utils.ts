import dayjs from "dayjs";
import type { MemoTimeBasis } from "@/contexts/ViewContext";
import { combineCELFilters } from "@/lib/cel-filter";

export const MONTH_DATE_FORMAT = "YYYY-MM" as const;
export const ISO_DATE_FORMAT = "YYYY-MM-DD" as const;

export const usesPersianCalendar = (locale: string | undefined): boolean => locale?.split("-")[0] === "fa";

const persianDayFormatter = new Intl.DateTimeFormat("en-u-ca-persian-nu-latn", { day: "numeric" });

export const getPersianDay = (date: Date): number => Number(persianDayFormatter.format(date));

/** The Gregorian dates bounding the Persian month containing the given local date. */
export const getPersianMonthBounds = (date: string): { start: string; end: string } => {
  const anchor = dayjs(date);
  const start = anchor.subtract(getPersianDay(anchor.toDate()) - 1, "day").startOf("day");
  let end = start.add(29, "day");
  while (getPersianDay(end.toDate()) !== 1) end = end.add(1, "day");
  return { start: start.format(ISO_DATE_FORMAT), end: end.format(ISO_DATE_FORMAT) };
};

/** A Gregorian month key uniquely identifying the Persian month that starts in it. */
export const getPersianMonthKey = (date: string): string => getPersianMonthBounds(date).start.slice(0, 7);

export const getPersianMonthAnchor = (month: string): string => `${month}-25`;

export const getToday = (): string => dayjs().format(ISO_DATE_FORMAT);
export const getCurrentMonth = (): string => dayjs().format(MONTH_DATE_FORMAT);

export const addMonths = (date: Date | string, count: number): string => {
  return dayjs(date).add(count, "month").format(MONTH_DATE_FORMAT);
};

/** "August 2026" for `YYYY-MM`, in the viewer's language. */
export const formatMonthLabel = (month: string, locale: string): string =>
  dayjs(usesPersianCalendar(locale) ? getPersianMonthAnchor(month) : month)
    .toDate()
    .toLocaleString(locale, { calendar: usesPersianCalendar(locale) ? "persian" : "gregory", year: "numeric", month: "long" });

/** "Friday, August 7" for `YYYY-MM-DD`, in the viewer's language; the input itself when it is not a date. */
export const formatDayLabel = (date: string, locale: string): string =>
  parseLocalDate(date)?.toLocaleDateString(locale, { weekday: "long", month: "long", day: "numeric" }) ?? date;

/**
 * The local midnight named by `YYYY-MM-DD`, or undefined for anything else — including
 * dates JS would silently roll forward (2026-02-30 → March 2).
 */
export const parseLocalDate = (value: string): Date | undefined => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const candidate = new Date(year, month - 1, day);
  if (candidate.getFullYear() !== year || candidate.getMonth() !== month - 1 || candidate.getDate() !== day) return undefined;
  return candidate;
};

/** A half-open `[start, end)` window in epoch seconds, in the viewer's local time zone. */
export interface LocalTimestampRange {
  startTimestamp: number;
  endTimestamp: number;
}

const toRange = (start: Date, end: Date): LocalTimestampRange => ({
  startTimestamp: Math.floor(start.getTime() / 1000),
  endTimestamp: Math.floor(end.getTime() / 1000),
});

/** The local calendar day named by `YYYY-MM-DD`, or undefined for an invalid date. */
export const getLocalDayTimestampRange = (value: string): LocalTimestampRange | undefined => {
  const start = parseLocalDate(value);
  if (!start) return undefined;
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return toRange(start, end);
};

/** The local calendar month named by `YYYY-MM`, or undefined for an invalid month. */
export const getLocalMonthTimestampRange = (value: string): LocalTimestampRange | undefined => {
  const start = parseLocalDate(`${value}-01`);
  if (!start) return undefined;
  return toRange(start, new Date(start.getFullYear(), start.getMonth() + 1, 1));
};

export const getPersianMonthTimestampRange = (month: string): LocalTimestampRange => {
  const bounds = getPersianMonthBounds(getPersianMonthAnchor(month));
  return toRange(parseLocalDate(bounds.start)!, parseLocalDate(bounds.end)!);
};

/** The CEL timestamp field a time basis is stored under. */
export const getTimeBasisField = (timeBasis: MemoTimeBasis): "created_ts" | "updated_ts" =>
  timeBasis === "update_time" ? "updated_ts" : "created_ts";

/** A CEL clause selecting memos whose `field` falls inside `range`. */
export const buildTimestampRangeFilter = (field: "created_ts" | "updated_ts", range: LocalTimestampRange): string =>
  `${field} >= timestamp(${range.startTimestamp}) && ${field} < timestamp(${range.endTimestamp})`;

/** `filter` narrowed to memos whose `timeBasis` timestamp falls inside `range`; unchanged when there is no range. */
export const withTimestampRange = (
  filter: string | undefined,
  range: LocalTimestampRange | undefined,
  timeBasis: MemoTimeBasis,
): string | undefined => (range ? combineCELFilters(filter, buildTimestampRangeFilter(getTimeBasisField(timeBasis), range)) : filter);
