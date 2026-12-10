import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { CalendarYear } from "@/components/CalendarView/CalendarYear";
import type { FilteredMemoStats } from "@/hooks/useFilteredMemoStats";

const env = vi.hoisted(() => ({ weekStartDayOffset: 1, reachability: "online" }));
vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ generalSetting: env }) }));
vi.mock("@/hooks/useReachability", () => ({ useReachability: () => env.reachability }));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => undefined }));

const stats: FilteredMemoStats = {
  loading: false,
  hasData: true,
  error: null,
  refetch: vi.fn(async () => {}),
  statistics: { activityStats: { "2024-02-29": 2 }, timeBasis: "create_time" },
  tags: {},
};
const show = (changes?: Partial<FilteredMemoStats>, year = "2024") =>
  render(
    <MemoryRouter initialEntries={["/spaces/a/calendar/2024?creator=bob"]}>
      <CalendarYear year={year} stats={{ ...stats, ...changes }} month={`${year}-02`} today="2026-12-02" />
    </MemoryRouter>,
  );

describe("calendar year", () => {
  it("keeps month links scoped and places leap day under the configured weekday", () => {
    show();
    const link = screen.getByRole("link", { name: "2 memos in february 2024" });
    expect(link).toHaveAttribute("href", "/spaces/a/calendar/2024/02?creator=bob");
    expect(screen.queryByRole("link", { name: "Feb 29" })).toBeNull();
    expect(link).toHaveAttribute("aria-current", "true");
    // February 29 is the Thursday of week five on a Monday-first calendar.
    expect(link.querySelector("svg[viewBox='0 0 84 60'] path:last-child")?.getAttribute("d")).toMatch(/^M37 48h/);
    expect(screen.getByRole("link", { name: "March 2024" })).toBeInTheDocument();
    expect(document.querySelectorAll("svg[viewBox^='0 0 84 ']")).toHaveLength(12);
    expect(screen.getByRole("link", { name: "Previous year" })).toHaveAttribute("href", "/spaces/a/calendar/2023?creator=bob");
  });
  it("moves the month tab stop with arrow keys while keeping the viewed month checked", () => {
    show();
    const grid = screen.getByRole("group", { name: "2024" });
    grid.style.gridTemplateColumns = "100px 100px 100px";
    const month = screen.getByRole("link", { name: "2 memos in february 2024" });
    expect(month.tabIndex).toBe(0);
    fireEvent.keyDown(month, { key: "ArrowDown" });
    const may = screen.getByRole("link", { name: "May 2024" });
    expect(may).toHaveFocus();
    expect(may.tabIndex).toBe(0);
    expect(month.tabIndex).toBe(-1);
    expect(month).toHaveAttribute("aria-current", "true");
    fireEvent.keyDown(may, { key: "End" });
    expect(screen.getByRole("link", { name: "December 2024" })).toHaveFocus();
  });
  it("keeps all months navigable before stats arrive and distinguishes a loaded empty year", () => {
    show({ hasData: false });
    expect(screen.getByRole("link", { name: "February 2024" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Loading");
    expect(document.querySelector('[aria-busy="true"]')).toBeInTheDocument();
    cleanup();
    show({ statistics: { activityStats: {}, timeBasis: "create_time" } });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("link", { name: "February 2024" }).querySelector("svg[viewBox='0 0 84 60'] path:last-child")).toHaveAttribute(
      "d",
      "",
    );
  });
  it("reserves four, five or six weeks before counts arrive", () => {
    // With a Monday week start, February 2021 occupies four complete weeks.
    show({ hasData: false }, "2021");
    for (const [month, height] of [
      ["February", 48],
      ["March", 60],
      ["May", 72],
    ] as const) {
      const svg = screen.getByRole("link", { name: `${month} 2021` }).querySelector("svg[width='84']");
      expect(svg).toHaveAttribute("viewBox", `0 0 84 ${height}`);
      expect(svg).toHaveAttribute("height", String(height));
    }
  });
  it("draws today in the primary color, with or without counts", () => {
    // December 2, 2026 is the Wednesday of week one on a Monday-first calendar.
    show({ hasData: false }, "2026");
    expect(screen.getByRole("link", { name: "December 2026" }).querySelector("path.fill-mu-primary")?.getAttribute("d")).toMatch(/^M25 0h/);
    expect(screen.getByRole("link", { name: "November 2026" }).querySelector("path.fill-mu-primary")).toBeNull();
  });
  it("offers a retry on failure and keeps existing counts on a background error", () => {
    show({ error: new Error("unavailable") });
    expect(screen.getByRole("link", { name: "2 memos in february 2024" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(stats.refetch).toHaveBeenCalledOnce();
  });
  it("shows the offline state when the device has no statistics", () => {
    env.reachability = "unreachable";
    try {
      show({ hasData: false });
      expect(screen.getByRole("status")).toHaveTextContent(/offline/i);
      expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    } finally {
      env.reachability = "online";
    }
  });
});
