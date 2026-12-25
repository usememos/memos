import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CalendarCell } from "@/components/ActivityCalendar/CalendarCell";
import type { CalendarDayCell } from "@/components/ActivityCalendar/types";

const makeDay = (overrides: Partial<CalendarDayCell> = {}): CalendarDayCell => ({
  date: "2025-05-01",
  label: 1,
  count: 0,
  isCurrentMonth: true,
  isToday: false,
  isSelected: false,
  ...overrides,
});

/** The button spans its column; the square chip inside it carries every visual. */
const chipOf = (button: HTMLElement) => button.firstElementChild as HTMLElement;

describe("CalendarCell empty-day clickability", () => {
  it("fires onClick for an in-month day with count=0", () => {
    const onClick = vi.fn();
    render(<CalendarCell day={makeDay()} maxCount={5} tooltipText="May 1, 2025" onClick={onClick} />);

    const button = screen.getByRole("button", { name: /May 1, 2025/ });
    fireEvent.click(button);

    expect(onClick).toHaveBeenCalledWith("2025-05-01");
  });

  it("renders an empty in-month day as interactive (tabIndex 0, not aria-disabled)", () => {
    render(<CalendarCell day={makeDay()} maxCount={5} tooltipText="May 1, 2025" onClick={() => {}} />);

    const button = screen.getByRole("button", { name: /May 1, 2025/ });
    expect(button).toHaveAttribute("tabindex", "0");
    expect(button).toHaveAttribute("aria-disabled", "false");
    expect(button).not.toHaveClass("mu-tooltip-trigger");
    expect(chipOf(button)).toHaveClass("bg-transparent");
  });

  it("still renders a populated in-month day as interactive", () => {
    const onClick = vi.fn();
    render(<CalendarCell day={makeDay({ count: 3 })} maxCount={5} tooltipText="May 1, 2025" onClick={onClick} />);

    const button = screen.getByRole("button", { name: /May 1, 2025/ });
    expect(button).toHaveClass("mu-tooltip-trigger");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledWith("2025-05-01");
  });

  it("outlines today without changing the numeral weight", () => {
    render(<CalendarCell day={makeDay({ isToday: true })} maxCount={5} tooltipText="May 1, 2025" onClick={() => {}} />);

    const button = screen.getByRole("button", { name: /May 1, 2025/ });
    expect(button).toHaveAttribute("aria-current", "date");
    expect(button).not.toHaveClass("font-semibold", "font-bold");
    expect(chipOf(button)).toHaveClass("border", "border-mu-text/40", "text-mu-text");
    expect(chipOf(button)).not.toHaveClass("border-transparent");
  });

  it("shows a picked today by its fill alone", () => {
    render(<CalendarCell day={makeDay({ isToday: true, isSelected: true })} maxCount={5} tooltipText="May 1, 2025" onClick={() => {}} />);

    const chip = chipOf(screen.getByRole("button", { name: /May 1, 2025/ }));
    expect(chip).toHaveClass("bg-mu-primary", "text-mu-on-primary", "border-transparent");
    expect(chip).not.toHaveClass("border-mu-text/40");
  });

  it("fills a selected day with the accent like a checked filter row, keeping the numeral weight", () => {
    render(<CalendarCell day={makeDay({ isSelected: true })} maxCount={5} tooltipText="May 1, 2025" onClick={() => {}} />);

    const button = screen.getByRole("button", { name: "May 1, 2025", pressed: true });
    expect(chipOf(button)).toHaveClass("bg-mu-primary", "text-mu-on-primary");
    expect(chipOf(button)).not.toHaveClass("font-medium");
    expect(chipOf(button)).not.toHaveClass("ring-2", "ring-inset");
    expect(chipOf(button)).not.toHaveClass("font-semibold", "font-bold");
  });

  it("announces the selected day as a state, not as English text in its name", () => {
    const { rerender } = render(<CalendarCell day={makeDay()} maxCount={5} tooltipText="1. Mai 2025" onClick={() => {}} />);
    expect(screen.getByRole("button", { name: "1. Mai 2025", pressed: false })).toBeInTheDocument();

    rerender(<CalendarCell day={makeDay({ isSelected: true })} maxCount={5} tooltipText="1. Mai 2025" onClick={() => {}} />);
    expect(screen.getByRole("button", { name: "1. Mai 2025", pressed: true })).toBeInTheDocument();
  });

  it("keeps the accent fill on a selected empty day under hover", () => {
    render(<CalendarCell day={makeDay({ isSelected: true })} maxCount={5} tooltipText="May 1, 2025" onClick={() => {}} />);

    const chip = chipOf(screen.getByRole("button", { name: "May 1, 2025", pressed: true }));
    // The empty-cell hover tint would replace bg-mu-primary on hover and strand the light numeral.
    expect(chip).not.toHaveClass("group-hover/day:bg-mu-well/40", "bg-transparent");
    expect(chip).toHaveClass("bg-mu-primary");
  });

  it("caps the chip so a wider container buys hit area, not calendar height", () => {
    render(<CalendarCell day={makeDay()} maxCount={5} tooltipText="May 1, 2025" onClick={() => {}} />);

    const button = screen.getByRole("button", { name: /May 1, 2025/ });
    // The square lives on the capped chip. Putting it back on the button would make row
    // height track the column width again, which is what made a widened rail so tall.
    expect(button).not.toHaveClass("aspect-square");
    expect(chipOf(button)).toHaveClass("aspect-square", "max-w-6");
  });

  it("does not render out-of-month days as interactive (no role=button)", () => {
    render(<CalendarCell day={makeDay({ isCurrentMonth: false })} maxCount={5} tooltipText="May 1, 2025" onClick={() => {}} />);

    expect(screen.queryByRole("button")).toBeNull();
  });
});
