import { Toast } from "@usememos/ui";

/**
 * The app's one toast manager. Code anywhere, inside React or not, adds toasts to it with
 * `toast.add({ title, type })`; main.tsx hands it to the `Toast.Provider` that renders them.
 * Errors stay until dismissed: pass `type: "danger"` with `timeout: 0`.
 */
export const toast = Toast.createToastManager();

/** Reports an error as a toast that stays until dismissed. */
export const showErrorToast = (title: string): void => {
  const id = `error:${title}`;
  // Base UI updates an existing toast in place. Close it first so the latest error comes to the front.
  toast.close(id);
  toast.add({ id, title, type: "danger", timeout: 0 });
};
