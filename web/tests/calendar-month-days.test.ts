import { describe, expect, it } from "vitest";
import { buildMonthDays, rotateWeekdays } from "@/components/ActivityCalendar/monthDays";

// May 2025 starts on a Thursday and ends on a Saturday.
const base = { month: "2025-05", data: {}, weekStartDayOffset: 0, today: "2025-05-16" };

describe("buildMonthDays", () => {
  it("pads a Sunday-first grid out to whole weeks", () => {
    const days = buildMonthDays(base);

    expect(days).toHaveLength(35);
    expect(days[0].date).toBe("2025-04-27");
    expect(days.at(-1)?.date).toBe("2025-05-31");
    expect(days.filter((day) => day.isCurrentMonth)).toHaveLength(31);
    expect(days.slice(0, 4).every((day) => !day.isCurrentMonth)).toBe(true);
  });

  it("realigns the padding when the week starts on Monday", () => {
    const days = buildMonthDays({ ...base, weekStartDayOffset: 1 });

    expect(days).toHaveLength(35);
    expect(days[0].date).toBe("2025-04-28");
    expect(days.at(-1)?.date).toBe("2025-06-01");
  });

  it("maps counts and flags onto the matching dates", () => {
    const days = buildMonthDays({ ...base, data: { "2025-05-02": 3 }, selectedDate: "2025-05-20" });
    const byDate = Object.fromEntries(days.map((day) => [day.date, day]));

    expect(byDate["2025-05-02"]).toMatchObject({ label: 2, count: 3 });
    expect(byDate["2025-05-16"].isToday).toBe(true);
    expect(byDate["2025-05-20"].isSelected).toBe(true);
    expect(days.filter((day) => day.isToday || day.isSelected)).toHaveLength(2);
  });

  it("renders a Persian month across Gregorian months and keeps ISO date keys", () => {
    const days = buildMonthDays({ month: "2024-03", persian: true, data: { "2024-04-01": 3 }, weekStartDayOffset: 6, today: "2024-03-20" });
    const current = days.filter((day) => day.isCurrentMonth);
    expect(current).toHaveLength(31);
    expect(current[0]).toMatchObject({ date: "2024-03-20", label: 1, isToday: true });
    expect(current.at(-1)).toMatchObject({ date: "2024-04-19", label: 31 });
    expect(current.find((day) => day.date === "2024-04-01")).toMatchObject({ label: 13, count: 3 });
  });

  it("includes leap day in Esfand and starts the next year on Nowruz", () => {
    const days = buildMonthDays({ month: "2025-02", persian: true, data: {}, weekStartDayOffset: 6, today: "2025-03-20" });
    const current = days.filter((day) => day.isCurrentMonth);
    expect(current).toHaveLength(30);
    expect(current.at(-1)).toMatchObject({ date: "2025-03-20", label: 30, isToday: true });
  });

  it("aligns a Persian month to the configured first weekday", () => {
    const days = buildMonthDays({ month: "2024-03", persian: true, data: {}, weekStartDayOffset: 1, today: "2024-03-20" });
    expect(days[0].date).toBe("2024-03-18");
    expect(days.find((day) => day.isCurrentMonth)?.date).toBe("2024-03-20");
  });
});

describe("rotateWeekdays", () => {
  const labels = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

  it("keeps Sunday first at offset 0 and moves Monday first at offset 1", () => {
    expect(rotateWeekdays(labels, 0)).toEqual(labels);
    expect(rotateWeekdays(labels, 1)).toEqual(["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]);
  });
});
