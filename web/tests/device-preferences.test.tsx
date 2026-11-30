import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  carryOverTimelineChoices,
  DEVICE_PREFERENCES_KEY,
  updateDevicePreferences,
  useDevicePreferences,
} from "@/hooks/useDevicePreferences";

describe("device preferences", () => {
  beforeEach(() => localStorage.clear());

  it("defaults to link previews and the reading copy on, and everything else off", () => {
    const { result } = renderHook(() => useDevicePreferences());
    expect(result.current).toEqual({
      linkPreview: true,
      doubleClickEdit: false,
      editInFocusMode: false,
      autoSaveMemo: false,
      compactMode: false,
      fullWidth: false,
      includeComments: false,
      keepOnDevice: true,
    });
  });

  it("carries over a compact mode choice saved as a Timeline view option, once", () => {
    localStorage.setItem(DEVICE_PREFERENCES_KEY, JSON.stringify({ linkPreview: false }));
    localStorage.setItem("memos-view-setting", JSON.stringify({ compactMode: true, maxColumns: 1 }));
    carryOverTimelineChoices();
    const { result } = renderHook(() => useDevicePreferences());
    expect(result.current).toEqual({
      linkPreview: false,
      doubleClickEdit: false,
      editInFocusMode: false,
      autoSaveMemo: false,
      compactMode: true,
      fullWidth: false,
      includeComments: false,
      keepOnDevice: true,
    });

    // The Timeline options are saved again without it; the copied choice stays.
    localStorage.setItem("memos-view-setting", JSON.stringify({ maxColumns: 2 }));
    carryOverTimelineChoices();
    expect(renderHook(() => useDevicePreferences()).result.current.compactMode).toBe(true);

    // A choice made here is never overwritten by the old one.
    act(() => updateDevicePreferences({ compactMode: false }));
    localStorage.setItem("memos-view-setting", JSON.stringify({ compactMode: true }));
    carryOverTimelineChoices();
    expect(result.current.compactMode).toBe(false);
  });

  it("moves a full width choice out of the Timeline view options", () => {
    localStorage.setItem("memos-view-setting", JSON.stringify({ fullWidth: true, maxColumns: 2, orderByTimeAsc: true }));
    carryOverTimelineChoices();
    expect(renderHook(() => useDevicePreferences()).result.current.fullWidth).toBe(true);
    // The Timeline keeps its own options and no longer holds the moved one, so clearing the
    // device preferences (signing out does) cannot bring the old choice back.
    expect(JSON.parse(localStorage.getItem("memos-view-setting") ?? "null")).toEqual({ maxColumns: 2, orderByTimeAsc: true });
    localStorage.removeItem(DEVICE_PREFERENCES_KEY);
    carryOverTimelineChoices();
    expect(renderHook(() => useDevicePreferences()).result.current.fullWidth).toBe(false);
  });

  it("carries nothing over when the Timeline options never held those choices", () => {
    localStorage.setItem("memos-view-setting", JSON.stringify({ maxColumns: 3 }));
    carryOverTimelineChoices();
    expect(localStorage.getItem(DEVICE_PREFERENCES_KEY)).toBeNull();
  });

  it("reads saved values and ignores malformed ones", () => {
    localStorage.setItem(DEVICE_PREFERENCES_KEY, JSON.stringify({ linkPreview: false, doubleClickEdit: "yes", editInFocusMode: 1 }));
    const { result } = renderHook(() => useDevicePreferences());
    expect(result.current).toEqual({
      linkPreview: false,
      doubleClickEdit: false,
      editInFocusMode: false,
      autoSaveMemo: false,
      compactMode: false,
      fullWidth: false,
      includeComments: false,
      keepOnDevice: true,
    });
  });

  it("persists updates and shares them with every reader", () => {
    const first = renderHook(() => useDevicePreferences());
    const second = renderHook(() => useDevicePreferences());
    act(() => updateDevicePreferences({ doubleClickEdit: true, editInFocusMode: true, includeComments: true }));
    const expected = {
      linkPreview: true,
      doubleClickEdit: true,
      editInFocusMode: true,
      autoSaveMemo: false,
      compactMode: false,
      fullWidth: false,
      includeComments: true,
      keepOnDevice: true,
    };
    expect(first.result.current).toEqual(expected);
    expect(second.result.current).toEqual(expected);
    expect(JSON.parse(localStorage.getItem(DEVICE_PREFERENCES_KEY) ?? "null")).toEqual(expected);
  });
});
