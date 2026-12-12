import { parseLocalDate } from "@/lib/calendar-utils";
import { ROUTES } from "@/router/routes";

/** The route's params as react-router hands them over; a type alias so `useParams` can take it. */
export type CalendarRouteParams = { year?: string; month?: string; day?: string };

const pad2 = (value: number) => String(value).padStart(2, "0");

/** `YYYY-MM` for a year and a 1-based month. */
export const buildMonthKey = (year: number, month: number): string => `${String(year).padStart(4, "0")}-${pad2(month)}`;

export type CalendarPeriod = { year: string } | { month: string; date?: string };

/**
 * Resolve `/calendar/:year/:month/:day?` params. Month and day accept one or two digits so a
 * hand-typed `/calendar/2026/8` still lands; the canonical form is zero-padded. Returns
 * undefined for anything that is not a real calendar date so the page can redirect.
 */
export const parseCalendarParams = ({ year, month, day }: CalendarRouteParams): CalendarPeriod | undefined => {
  if (!year || !/^\d{4}$/.test(year) || Number(year) < 100) return undefined;
  if (month === undefined) return day === undefined ? { year } : undefined;
  if (!/^\d{1,2}$/.test(month)) return undefined;
  const monthNumber = Number(month);
  if (monthNumber < 1 || monthNumber > 12) return undefined;
  const monthKey = buildMonthKey(Number(year), monthNumber);
  if (day === undefined) return { month: monthKey };
  if (!/^\d{1,2}$/.test(day)) return undefined;
  const date = `${monthKey}-${pad2(Number(day))}`;
  return parseLocalDate(date) ? { month: monthKey, date } : undefined;
};

/** Canonical path for a year, month, or day. */
export const buildCalendarPath = (period: string, date?: string): string => {
  const base = `${ROUTES.CALENDAR}/${period.replace("-", "/")}`;
  return date ? `${base}/${date.slice(-2)}` : base;
};

export const getMonthOfDate = (date: string): string => date.slice(0, 7);

/** The day a month shows by default: today when the month is the current one, else the first. */
export const getDefaultDate = (month: string, today: string): string => (getMonthOfDate(today) === month ? today : `${month}-01`);
