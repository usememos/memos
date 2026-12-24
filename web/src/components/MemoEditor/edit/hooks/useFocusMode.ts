import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import type { EditorController } from "../types/editorController";

/** Keep the inline slot stable and the caret in view as the frame changes. */
export function useFocusMode(expanded: boolean, editor: RefObject<EditorController | null>) {
  const [container, containerRef] = useState<HTMLDivElement | null>(null);
  const height = useRef(0);
  const previous = useRef(expanded);

  useLayoutEffect(() => {
    if (!container) return;

    if (previous.current !== expanded) {
      previous.current = expanded;
      // Changing positioning can reset the scroll offset even though the
      // cursor survived. Reveal the live selection once layout has settled.
      const controller = editor.current;
      controller?.focus();
      requestAnimationFrame(() => {
        if (controller?.hasFocus()) controller.scrollIntoView();
      });
    }
    if (!expanded) {
      const measure = () => {
        height.current = container.getBoundingClientRect().height;
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(container);
      return () => observer.disconnect();
    }

    // Mobile keyboards shrink the visual viewport without changing dvh.
    const viewport = window.visualViewport;
    if (!viewport) return;
    const resize = () => {
      container.style.setProperty("--memo-viewport", `${viewport.height}px`);
      container.style.setProperty("--memo-offset", `${viewport.offsetTop}px`);
    };
    resize();
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", resize);
      container.style.removeProperty("--memo-viewport");
      container.style.removeProperty("--memo-offset");
    };
  }, [container, expanded, editor]);

  return { containerRef, placeholderHeight: height.current };
}
