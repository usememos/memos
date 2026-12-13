import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { PersianCalendarYear } from "@/components/CalendarView/PersianCalendarYear";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "fa" } }) }));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));

describe("Persian year picker", () => {
  it("navigates Persian years and keeps Gregorian links and filters", () => {
    render(
      <MemoryRouter initialEntries={["/calendar/2025/02?filter=test"]}>
        <PersianCalendarYear month="2025-02" onSelect={vi.fn()} />
      </MemoryRouter>,
    );

    expect(screen.getByRole("link", { name: /۱۴۰۳ فروردین/ })).toHaveAttribute("href", "/calendar/2024/03?filter=test");
    expect(screen.getByRole("link", { name: /۱۴۰۳ اسفند/ })).toHaveAttribute("aria-current", "true");
    fireEvent.click(screen.getByRole("button", { name: "calendar.next-year" }));
    expect(screen.getByRole("link", { name: /۱۴۰۴ فروردین/ })).toHaveAttribute("href", "/calendar/2025/03?filter=test");
  });

  it("limits the earliest Persian year to supported months", () => {
    render(
      <MemoryRouter initialEntries={["/calendar/0100"]}>
        <PersianCalendarYear month="0100-01" onSelect={vi.fn()} />
      </MemoryRouter>,
    );

    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/calendar/0100/01", "/calendar/0100/02"]);
    expect(screen.getByRole("button", { name: "calendar.previous-year" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "calendar.next-year" }));
    expect(screen.getAllByRole("link")[0]).toHaveAttribute("href", "/calendar/0100/03");
    expect(screen.getByRole("button", { name: "calendar.previous-year" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "calendar.previous-year" }));
    expect(screen.getAllByRole("link")[0]).toHaveAttribute("href", "/calendar/0100/01");
  });

  it("limits the latest Persian year to supported months", () => {
    render(
      <MemoryRouter initialEntries={["/calendar/9999/12"]}>
        <PersianCalendarYear month="9999-12" onSelect={vi.fn()} />
      </MemoryRouter>,
    );

    const links = screen.getAllByRole("link");
    expect(links[0]).toHaveAttribute("href", "/calendar/9999/03");
    expect(links[links.length - 1]).toHaveAttribute("href", "/calendar/9999/12");
    expect(screen.getByRole("button", { name: "calendar.next-year" })).toBeDisabled();
  });
});
