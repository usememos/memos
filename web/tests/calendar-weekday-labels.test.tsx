import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MonthCalendar } from "@/components/ActivityCalendar/MonthCalendar";
import i18n from "@/i18n";

vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ generalSetting: { weekStartDayOffset: 1 } }) }));

it("keeps the sidebar's narrow weekday labels in column order when the locale changes", async () => {
  await i18n.changeLanguage("vi");
  render(<MonthCalendar month="2025-05" data={{}} />);
  const labels = () => Array.from(screen.getByRole("group").firstElementChild!.children, (cell) => cell.textContent);
  expect(labels()).toEqual(["T2", "T3", "T4", "T5", "T6", "T7", "CN"]);

  await act(() => i18n.changeLanguage("en"));
  expect(labels()).toEqual(["M", "T", "W", "T", "F", "S", "S"]);
});
