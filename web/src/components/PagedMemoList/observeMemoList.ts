/** Track the width for grid layout and the transition from a short list to a scrollable page. */
export function observeMemoList(list: HTMLElement, onWidthChange: (width: number) => void) {
  // WebKit can stop updating the page's scrollbars when the editor cancels beforeinput
  // on a page that fits the viewport. Clearing a filter then leaves a long list unscrollable.
  const isWebKit = navigator.vendor === "Apple Computer, Inc.";
  const root = document.documentElement;
  let scrollable = false;
  let editedWhileShort = false;
  const onBeforeInput = (event: InputEvent) => {
    if (!scrollable && event.defaultPrevented) editedWhileShort = true;
  };
  const observer = new ResizeObserver(([entry]) => {
    onWidthChange(entry?.contentRect.width ?? list.clientWidth);
    if (!isWebKit) return;

    scrollable = root.scrollHeight > root.clientHeight;
    if (!scrollable || !editedWhileShort) return;
    editedWhileShort = false;

    // Leave dialog scroll locks alone. A change of overflow mode makes WebKit
    // recalculate the scrollbar before we return control to the stylesheet.
    if (root.style.overflowY || document.body.style.overflowY) return;
    root.style.overflowY = "scroll";
    void root.offsetHeight;
    root.style.overflowY = "";
  });
  if (isWebKit) list.addEventListener("beforeinput", onBeforeInput);
  observer.observe(list);
  return () => {
    observer.disconnect();
    list.removeEventListener("beforeinput", onBeforeInput);
  };
}
