import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useLocation } from "@/components/MemoEditor/edit/hooks/useLocation";
import { normalizeDigits } from "@/utils/digits";

describe("normalizeDigits", () => {
  it.each([
    ["\u0663\u066b\u0665", "3.5"], // Arabic-Indic digits with the Arabic decimal separator
    ["\u0661\u0662\u0663\u0664", "1234"],
    ["\u06f1\u06f2\u06f3\u06f4", "1234"], // Persian digits
    ["\uff12\uff10\uff12\uff16", "2026"], // fullwidth digits
    ["2026-12-22 \u0661\u0662:\u0663\u0660", "2026-12-22 12:30"],
    ["abc 42", "abc 42"],
  ])("folds %j to %j", (input, expected) => {
    expect(normalizeDigits(input)).toBe(expected);
  });
});

describe("useLocation coordinates typed on an Arabic keyboard", () => {
  it("applies Arabic-Indic latitude and Persian longitude to the position", () => {
    const { result } = renderHook(() => useLocation());
    act(() => result.current.handlePositionChange({ lat: 1, lng: 2 }));

    act(() => result.current.updateCoordinate("lat", "\u0663\u0662\u066b\u0665")); // 32.5
    act(() => result.current.updateCoordinate("lng", "\u06f4\u06f4\u002e\u06f1")); // 44.1

    expect(result.current.state.position).toEqual({ lat: 32.5, lng: 44.1 });
  });
});
