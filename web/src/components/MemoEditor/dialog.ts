import type { Dialog } from "@base-ui/react/dialog";

// The editor handles its popups first, then its Escape binding exits focus
// mode. Keep that same key from dismissing this dialog or a parent panel.
export const stopHandledEscape: Dialog.Popup.Props["onKeyDown"] = (event) => {
  if (event.key !== "Escape" || !event.defaultPrevented) return;
  event.preventBaseUIHandler();
  event.stopPropagation();
};
