import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DWELL_MS, usePlayback } from "@/components/WelcomeGuide/usePlayback";

const START_MS = 400;

describe("welcome guide playback", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("plays each step once and rests on the last", () => {
    const { result } = renderHook(() => usePlayback({ page: 0, steps: 3, playing: true, still: false }));
    expect(result.current).toMatchObject({ step: 0, lit: null });

    act(() => vi.advanceTimersByTime(START_MS));
    expect(result.current).toMatchObject({ step: 1, lit: 1 });

    act(() => vi.advanceTimersByTime(DWELL_MS * 2));
    expect(result.current).toMatchObject({ step: 3, lit: 3 });

    act(() => vi.advanceTimersByTime(DWELL_MS * 5));
    expect(result.current).toMatchObject({ step: 3, lit: 3 });
  });

  it("uses a page's own times, and starts over on a new page", () => {
    const dwell = [100, 100];
    const { result, rerender } = renderHook(({ page }) => usePlayback({ page, steps: 3, dwell, playing: true, still: false }), {
      initialProps: { page: 0 },
    });

    act(() => vi.advanceTimersByTime(START_MS + 200));
    expect(result.current).toMatchObject({ step: 3, lit: 3 });

    rerender({ page: 1 });
    expect(result.current).toMatchObject({ step: 0, lit: null });
    act(() => vi.advanceTimersByTime(START_MS));
    expect(result.current).toMatchObject({ step: 1, lit: 1 });
  });

  it("ends the run when a step is shown by hand", () => {
    const { result } = renderHook(() => usePlayback({ page: 0, steps: 3, playing: true, still: false }));
    act(() => vi.advanceTimersByTime(START_MS));

    act(() => result.current.show(3));
    expect(result.current).toMatchObject({ step: 3, lit: 3 });

    act(() => result.current.show(1));
    act(() => vi.advanceTimersByTime(DWELL_MS * 5));
    expect(result.current).toMatchObject({ step: 1, lit: 1 });
  });

  it("counts each pick, so the step already on show can play again", () => {
    const { result } = renderHook(() => usePlayback({ page: 0, steps: 3, playing: true, still: false }));
    act(() => vi.advanceTimersByTime(START_MS));
    const before = result.current.run;

    act(() => result.current.show(1));
    expect(result.current).toMatchObject({ step: 1, lit: 1, run: before + 1 });

    act(() => result.current.show(1));
    expect(result.current).toMatchObject({ step: 1, lit: 1, run: before + 2 });
  });

  it("shows the scene finished under reduced motion, and still lights a picked row", () => {
    const { result } = renderHook(() => usePlayback({ page: 0, steps: 4, playing: true, still: true }));
    act(() => vi.advanceTimersByTime(START_MS + DWELL_MS * 5));
    expect(result.current).toMatchObject({ step: 4, lit: null });

    act(() => result.current.show(2));
    expect(result.current).toMatchObject({ step: 4, lit: 2 });
  });

  it("holds the run while the tab is hidden", () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const { result } = renderHook(() => usePlayback({ page: 0, steps: 2, playing: true, still: false }));

    act(() => vi.advanceTimersByTime(START_MS + DWELL_MS * 3));
    expect(result.current).toMatchObject({ step: 0, lit: null });

    hidden.mockReturnValue(false);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current).toMatchObject({ step: 1, lit: 1 });
  });

  it("does nothing while the guide is closed", () => {
    const { result } = renderHook(() => usePlayback({ page: 0, steps: 3, playing: false, still: false }));
    act(() => vi.advanceTimersByTime(START_MS + DWELL_MS * 3));
    expect(result.current).toMatchObject({ step: 0, lit: null });
  });
});
