import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MonthCalendar } from "@/components/ActivityCalendar/MonthCalendar";
import { CalendarGrid } from "@/components/CalendarView/CalendarGrid";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "fa" } }) }));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key.split(".").at(-1) ?? key }));
vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ generalSetting: { weekStartDayOffset: 1 } }) }));
vi.mock("@/contexts/ViewContext", () => ({ useView: () => ({ timeBasis: "create_time" }) }));
vi.mock("@/components/ActivityCalendar/CalendarCell", () => ({ CalendarCell: () => null }));
vi.mock("@/components/CalendarView/CalendarDayCell", () => ({
  CalendarDayCell: () => null,
  layoutForCellSize: () => ({ slim: false }),
}));

describe("Persian calendar week start", () => {
  it("uses the configured weekday in the activity calendar", () => {
    render(<MonthCalendar month="2024-03" data={{}} />);
    const calendar = screen.getByRole("group");
    expect(calendar.querySelector('[aria-hidden="true"]')?.textContent).toBe("mtwtfss");
  });

  it("uses the configured weekday in the main calendar", () => {
    render(
      <CalendarGrid
        month="2024-03"
        monthLabel="Farvardin"
        today="2024-03-20"
        counts={{}}
        model={{}}
        pending={false}
        showRows={false}
        showAuthors={false}
      />,
    );
    const calendar = screen.getByRole("group", { name: "Farvardin" });
    expect(calendar.querySelector('[aria-hidden="true"]')?.textContent).toBe("montuewedthufrisatsun");
  });
});
