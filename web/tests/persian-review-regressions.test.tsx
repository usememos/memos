import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider, useParams } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildMonthDays } from "@/components/ActivityCalendar/monthDays";
import { CalendarHeader } from "@/components/CalendarView/CalendarHeader";
import { KeepScene } from "@/components/WelcomeGuide/scenes";
import type { FilteredMemoStats } from "@/hooks/useFilteredMemoStats";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "fa" } }) }));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));
vi.mock("@/components/ActivityCalendar/MonthCalendar", () => ({
  MonthCalendar: ({ month, data }: { month: string; data: Record<string, number> }) => (
    <output data-testid="sample-calendar">{JSON.stringify({ month, data })}</output>
  ),
}));

const stats: FilteredMemoStats = {
  loading: false,
  hasData: true,
  error: null,
  refetch: async () => {},
  statistics: { activityStats: {}, timeBasis: "create_time" },
  tags: {},
};

afterEach(() => vi.useRealTimers());

describe("Persian calendar review regressions", () => {
  it.each(["2026-12-13T12:00:00", "2026-12-24T12:00:00"])("shows sample activity in its displayed month on %s", (date) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(date));
    render(<KeepScene step={1} lit={1} run={0} />);
    const { month, data } = JSON.parse(screen.getByTestId("sample-calendar").textContent!) as {
      month: string;
      data: Record<string, number>;
    };
    const days = buildMonthDays({ month, data, persian: true, weekStartDayOffset: 1, today: date.slice(0, 10) });
    expect(days.filter((day) => day.isCurrentMonth && day.count > 0).length).toBeGreaterThanOrEqual(6);
  });

  it("opens a Persian year picker for a year-only route and closes onto its month", async () => {
    const Header = () => {
      const { year, month } = useParams();
      return (
        <CalendarHeader
          month="2025-01"
          monthLabel="January 2025"
          today="2026-12-13"
          closable
          stats={stats}
          pickerYear={month ? undefined : year}
          persian
        />
      );
    };
    const router = createMemoryRouter([{ path: "/calendar/:year/:month?", element: <Header /> }], {
      initialEntries: ["/calendar/2025?filter=test"],
    });
    render(<RouterProvider router={router} />);
    const dialog = await screen.findByRole("dialog", { name: "calendar.select-month" });
    expect(screen.getByRole("link", { name: /۱۴۰۳ فروردین/ })).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(router.state.location.pathname).toBe("/calendar/2025/01"));
    expect(router.state.location.search).toBe("?filter=test");
  });

  it("automatically opens the Persian picker for the earliest supported year", async () => {
    const router = createMemoryRouter(
      [
        {
          path: "/calendar/:year",
          element: (
            <CalendarHeader month="0100-01" monthLabel="January 0100" today="2026-12-13" closable stats={stats} pickerYear="0100" persian />
          ),
        },
      ],
      { initialEntries: ["/calendar/0100"] },
    );
    render(<RouterProvider router={router} />);
    const dialog = await screen.findByRole("dialog", { name: "calendar.select-month" });
    expect(dialog.querySelector('a[href="/calendar/0100/01"]')).toBeInTheDocument();
    expect(dialog.querySelector('a[href^="/calendar/1999"]')).not.toBeInTheDocument();
  });

  it("follows browser history while the Persian year picker remains open", async () => {
    const Header = () => {
      const { year, month } = useParams();
      const monthKey = `${year}-${month}`;
      return <CalendarHeader month={monthKey} monthLabel={monthKey} today="2026-12-13" closable stats={stats} persian />;
    };
    const router = createMemoryRouter([{ path: "/calendar/:year/:month", element: <Header /> }], {
      initialEntries: ["/calendar/2024/02?filter=test", "/calendar/2025/02?filter=test"],
    });
    render(<RouterProvider router={router} />);
    fireEvent.click(screen.getByRole("button", { name: /calendar.select-month/ }));
    const dialog = await screen.findByRole("dialog", { name: "calendar.select-month" });
    expect(within(dialog).getByRole("link", { name: /۱۴۰۳ اسفند/ })).toHaveAttribute("aria-current", "true");

    fireEvent.click(within(dialog).getByRole("button", { name: "calendar.next-year" }));
    expect(within(dialog).getByRole("link", { name: /۱۴۰۴ فروردین/ })).toBeInTheDocument();

    await act(() => router.navigate(-1));
    expect(within(dialog).getByRole("link", { name: /۱۴۰۲ اسفند/ })).toHaveAttribute("aria-current", "true");
    expect(within(dialog).getByRole("link", { name: /۱۴۰۲ اسفند/ })).toHaveAttribute("href", "/calendar/2024/02?filter=test");

    await act(() => router.navigate(1));
    expect(within(dialog).getByRole("link", { name: /۱۴۰۳ اسفند/ })).toHaveAttribute("aria-current", "true");
  });

  it("keeps the picker synchronized after selecting a month and going back", async () => {
    const Header = () => {
      const { year, month } = useParams();
      const monthKey = `${year}-${month}`;
      return <CalendarHeader month={monthKey} monthLabel={monthKey} today="2026-12-13" closable stats={stats} persian />;
    };
    const router = createMemoryRouter([{ path: "/calendar/:year/:month", element: <Header /> }], {
      initialEntries: ["/calendar/2024/02"],
    });
    render(<RouterProvider router={router} />);
    fireEvent.click(screen.getByRole("button", { name: /calendar.select-month/ }));
    let dialog = await screen.findByRole("dialog", { name: "calendar.select-month" });
    fireEvent.click(within(dialog).getByRole("button", { name: "calendar.next-year" }));
    fireEvent.click(within(dialog).getByRole("link", { name: /۱۴۰۳ اسفند/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/calendar/2025/02"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /calendar.select-month/ }));
    dialog = await screen.findByRole("dialog", { name: "calendar.select-month" });
    expect(within(dialog).getByRole("link", { name: /۱۴۰۳ اسفند/ })).toHaveAttribute("aria-current", "true");
    await act(() => router.navigate(-1));
    expect(within(dialog).getByRole("link", { name: /۱۴۰۲ اسفند/ })).toHaveAttribute("aria-current", "true");
  });
});
