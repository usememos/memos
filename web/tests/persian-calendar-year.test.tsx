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
});
