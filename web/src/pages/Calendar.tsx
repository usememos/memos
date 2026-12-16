import { useTranslation } from "react-i18next";
import { Navigate, useLocation, useParams } from "react-router-dom";
import { buildCalendarPath, CalendarView, parseCalendarParams } from "@/components/CalendarView";
import type { CalendarRouteParams } from "@/components/CalendarView/paths";
import { getCurrentMonth, getPersianMonthKey, getToday, usesPersianCalendar } from "@/lib/calendar-utils";
import { collectionPathForLocation } from "@/router/routes";

/** `/calendar/:year?/:month?/:day?` — anything that is not a real date lands on this month. */
const Calendar = () => {
  const location = useLocation();
  const { i18n } = useTranslation();
  const period = parseCalendarParams(useParams<CalendarRouteParams>());
  if (!period) {
    return (
      <Navigate
        to={{
          pathname: collectionPathForLocation(
            buildCalendarPath(usesPersianCalendar(i18n.language) ? getPersianMonthKey(getToday()) : getCurrentMonth()),
            location.pathname,
          ),
          search: location.search,
        }}
        replace
      />
    );
  }
  if ("year" in period) {
    const currentMonth = usesPersianCalendar(i18n.language) ? getPersianMonthKey(getToday()) : getCurrentMonth();
    const month = location.state?.calendarMonth ?? (currentMonth.startsWith(period.year) ? currentMonth : `${period.year}-01`);
    return <CalendarView month={month} date={location.state?.calendarDate} pickerYear={period.year} />;
  }
  return <CalendarView {...period} />;
};

export default Calendar;
