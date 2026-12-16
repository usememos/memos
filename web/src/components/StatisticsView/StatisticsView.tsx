import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MonthCalendar } from "@/components/ActivityCalendar";
import { useMemoFilterContext } from "@/contexts/MemoFilterContext";
import { useDateFilterNavigation } from "@/hooks";
import { getCurrentMonth, getPersianMonthKey, getToday, usesPersianCalendar } from "@/lib/calendar-utils";
import type { StatisticsData } from "@/types/statistics";
import { MonthNavigator } from "./MonthNavigator";

interface Props {
  statisticsData: StatisticsData;
  onDateSelect?: () => void;
}

const StatisticsCalendar = (props: Props & { persian: boolean }) => {
  const { statisticsData } = props;
  const { activityStats, timeBasis } = statisticsData;
  const { filters } = useMemoFilterContext();
  const navigateToDateFilter = useDateFilterNavigation();
  const [visibleMonthString, setVisibleMonthString] = useState(() => (props.persian ? getPersianMonthKey(getToday()) : getCurrentMonth()));
  const selectedDate = filters.find((filter) => filter.factor === "displayTime")?.value;

  return (
    <div className="group flex w-full flex-col text-mu-text-secondary animate-fade-in">
      <MonthNavigator visibleMonth={visibleMonthString} onMonthChange={setVisibleMonthString} />

      <div className="w-full animate-scale-in">
        <MonthCalendar
          month={visibleMonthString}
          data={activityStats}
          selectedDate={selectedDate}
          onClick={(date) => {
            navigateToDateFilter(date);
            props.onDateSelect?.();
          }}
          timeBasis={timeBasis}
        />
      </div>
    </div>
  );
};

const StatisticsView = (props: Props) => {
  const { i18n } = useTranslation();
  const persian = usesPersianCalendar(i18n.language);
  return <StatisticsCalendar key={persian ? "persian" : "gregory"} {...props} persian={persian} />;
};

export default StatisticsView;
