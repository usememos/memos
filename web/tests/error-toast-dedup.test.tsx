import { act, render, screen } from "@testing-library/react";
import { Toast } from "@usememos/ui";
import { describe, expect, it } from "vitest";
import { showErrorToast, toast } from "@/lib/toast";

/** Reads the live toast list behind the app's singleton manager. */
function ToastProbe() {
  const { toasts } = Toast.useToastManager();
  const titles = toasts.filter((t) => t.transitionStatus !== "ending").map((t) => String(t.title));
  return <output data-testid="toast-titles">{JSON.stringify(titles)}</output>;
}

const renderManager = () =>
  render(
    <Toast.Provider toastManager={toast}>
      <ToastProbe />
    </Toast.Provider>,
  );

const shownTitles = (): string[] => JSON.parse(screen.getByTestId("toast-titles").textContent ?? "[]");
const countOf = (title: string) => shownTitles().filter((shown) => shown === title).length;

describe("showErrorToast", () => {
  it("stacks one toast for the same report repeated, not one per report", () => {
    renderManager();
    const title = "Failed to save memo: quota refused";

    act(() => {
      showErrorToast(title);
      showErrorToast(title);
      showErrorToast(title);
    });

    expect(countOf(title)).toBe(1);
  });

  it("keeps a separate toast for each distinct report", () => {
    renderManager();

    act(() => {
      showErrorToast("Failed to save memo: quota refused");
      showErrorToast("Failed to upload: network unreachable");
    });

    expect(countOf("Failed to save memo: quota refused")).toBe(1);
    expect(countOf("Failed to upload: network unreachable")).toBe(1);
  });

  it("brings a repeated error back to the front without duplicating it", () => {
    renderManager();
    const save = "Failed to save memo";
    const upload = "Failed to upload";

    act(() => showErrorToast(save));
    act(() => showErrorToast(upload));
    act(() => showErrorToast(save));

    expect(shownTitles()).toEqual([save, upload]);
  });

  it("shows the report again after its toast was closed", () => {
    renderManager();
    const title = "Failed to save memo: gone";

    act(() => showErrorToast(title));
    act(() => toast.close());
    expect(shownTitles()).toEqual([]);
    act(() => showErrorToast(title));

    expect(countOf(title)).toBe(1);
  });
});
