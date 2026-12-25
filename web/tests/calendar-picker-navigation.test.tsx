import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { CalendarViewProps } from "@/components/CalendarView/CalendarView";
import type { FilteredMemoStats } from "@/hooks/useFilteredMemoStats";
import Calendar from "@/pages/Calendar";

vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ generalSetting: { weekStartDayOffset: 1 } }) }));
vi.mock("@/hooks/useReachability", () => ({ useReachability: () => "online" }));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => undefined }));
// The page with its real header and picker; the month grid and its queries are left out.
vi.mock("@/components/CalendarView/CalendarView", async () => {
  const { CalendarHeader } = await import("@/components/CalendarView/CalendarHeader");
  const stats: FilteredMemoStats = {
    loading: false,
    hasData: true,
    error: null,
    refetch: async () => {},
    statistics: { activityStats: {}, timeBasis: "create_time" },
    tags: {},
  };
  return {
    CalendarView: ({ month, date, pickerYear }: CalendarViewProps) => (
      <>
        <output>{`${month} ${date ?? "no day"}`}</output>
        <CalendarHeader
          stats={stats}
          month={month}
          monthLabel={month}
          date={date}
          pickerYear={pickerYear}
          today="2026-12-02"
          activeDate={date}
          closable
        />
      </>
    ),
  };
});

const DAY = "/calendar/2026/11/22?filter=tagSearch%3Awork";

const show = (entry: string) => {
  const router = createMemoryRouter([{ path: "/calendar/:year?/:month?/:day?", element: <Calendar /> }], { initialEntries: [entry] });
  render(<RouterProvider router={router} />);
  return router;
};
const address = (router: ReturnType<typeof show>) => `${router.state.location.pathname}${router.state.location.search}`;
const openPicker = async (router: ReturnType<typeof show>) => {
  fireEvent.click(screen.getByRole("button", { name: /Select month$/ }));
  await screen.findByRole("dialog", { name: "Select month" });
  return router;
};

describe("calendar month picker navigation", () => {
  it("opens on the year as its own history entry and steps back on Escape", async () => {
    const router = show(DAY);
    const origin = router.state.location.key;
    await openPicker(router);
    expect(address(router)).toBe("/calendar/2026?filter=tagSearch%3Awork");
    // The month and the open day stay behind the picker.
    expect(screen.getByRole("status")).toHaveTextContent("2026-11 2026-11-22");

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(address(router)).toBe(DAY));
    // The same entry it opened from, not a copy stacked on it.
    expect(router.state.location.key).toBe(origin);
  });

  it("steps years in place and replaces the picker's entry with the chosen month", async () => {
    const router = await openPicker(show(DAY));
    fireEvent.click(screen.getByRole("link", { name: "Previous year" }));
    await waitFor(() => expect(address(router)).toBe("/calendar/2025?filter=tagSearch%3Awork"));
    expect(screen.getByRole("status")).toHaveTextContent("2026-11 2026-11-22");

    fireEvent.click(screen.getByRole("link", { name: "March 2025" }));
    await waitFor(() => expect(address(router)).toBe("/calendar/2025/03?filter=tagSearch%3Awork"));
    expect(screen.queryByRole("dialog")).toBeNull();
    await router.navigate(-1);
    await waitFor(() => expect(address(router)).toBe(DAY));
  });

  it("returns to the open day when the shown month is picked again", async () => {
    const router = show(DAY);
    const origin = router.state.location.key;
    await openPicker(router);
    const shown = screen.getByRole("link", { name: "November 2026" });
    expect(shown).toHaveAttribute("href", "/calendar/2026/11/22?filter=tagSearch%3Awork");
    fireEvent.click(shown);
    await waitFor(() => expect(address(router)).toBe(DAY));
    expect(router.state.location.key).toBe(origin);
  });

  it("shows January behind a year opened by its address and closes onto it", async () => {
    const router = show("/calendar/2025");
    await screen.findByRole("dialog", { name: "Select month" });
    expect(screen.getByRole("status")).toHaveTextContent("2025-01 no day");

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(address(router)).toBe("/calendar/2025/01"));
  });
});
