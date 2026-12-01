import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

/** The pause before a page's first step, so the page change settles first. */
const START_MS = 400;
/** How long a step stays lit before the next one, unless the page gives its own times. */
export const DWELL_MS = 1700;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

const subscribeReducedMotion = (onChange: () => void) => {
  const query = window.matchMedia?.(REDUCED_MOTION);
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
};

/** Whether the reader asked for less motion; the guide then shows every scene finished. */
export const useReducedMotion = () =>
  useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia?.(REDUCED_MOTION).matches ?? false,
    () => false,
  );

interface Options {
  /** The page on show. A new page starts its scene from the beginning. */
  page: number;
  /** How many steps the page's scene has: one per row. */
  steps: number;
  /** Time each step stays before the next, when it is not `DWELL_MS`. Must keep its identity between renders. */
  dwell?: readonly number[];
  /** False while the guide is closed. */
  playing: boolean;
  /** Reduced motion: nothing plays, and the scene is shown finished. */
  still: boolean;
}

/**
 * Plays a page's scene once: step 0 is the scene before anything happened, then each step
 * in turn, resting on the last. Showing a step by hand ends the run. A hidden tab holds
 * the run where it is, so nobody comes back to a scene that played unseen.
 */
export function usePlayback({ page, steps, dwell, playing, still }: Options) {
  const [state, setState] = useState<{ page: number; step: number; lit: number | null }>({ page, step: 0, lit: null });
  // Counts the steps picked by hand, so picking the step already on show plays it again.
  const [run, setRun] = useState(0);
  const stop = useRef<() => void>(undefined);

  useEffect(() => {
    if (!playing || still) return;
    let step = 0;
    let timer: number | undefined;
    const advance = () => {
      if (document.hidden) {
        document.addEventListener("visibilitychange", advance, { once: true });
        return;
      }
      step += 1;
      setState({ page, step, lit: step });
      if (step < steps) timer = window.setTimeout(advance, dwell?.[step - 1] ?? DWELL_MS);
    };
    const cancel = () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", advance);
    };
    timer = window.setTimeout(advance, START_MS);
    stop.current = cancel;
    return () => {
      cancel();
      // Back to the start, so a guide opened again does not flash its last frame.
      setState({ page, step: 0, lit: null });
    };
  }, [page, steps, dwell, playing, still]);

  /** Shows one step and lights its row, in place of whatever was playing. */
  const show = useCallback(
    (step: number) => {
      stop.current?.();
      setState({ page, step, lit: step });
      setRun((count) => count + 1);
    },
    [page],
  );

  const current = state.page === page ? state : { step: 0, lit: null };
  return { step: still ? steps : current.step, lit: current.lit, run, show };
}
