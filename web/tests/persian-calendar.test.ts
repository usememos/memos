import { describe, expect, it } from "vitest";
import { getPersianMonthBounds, getPersianMonthKey, getPersianMonthTimestampRange } from "@/lib/calendar-utils";

describe("Persian calendar months", () => {
  it("finds the month across a Gregorian year boundary", () => {
    expect(getPersianMonthBounds("2025-01-01")).toEqual({ start: "2024-12-21", end: "2025-01-20" });
    expect(getPersianMonthKey("2025-01-01")).toBe("2024-12");
  });

  it("builds a half-open range from local midnights", () => {
    const range = getPersianMonthTimestampRange("2024-03");
    expect(range.startTimestamp).toBe(new Date(2024, 2, 20).getTime() / 1000);
    expect(range.endTimestamp).toBe(new Date(2024, 3, 20).getTime() / 1000);
  });

  it("supports a month whose exclusive end falls in a five-digit year", () => {
    const range = getPersianMonthTimestampRange("9999-12");
    expect(range.endTimestamp).toBe(new Date(10000, 0, 21).getTime() / 1000);
  });
});
