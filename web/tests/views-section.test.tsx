import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { SIDEBAR_ROW_SLOT_BUTTON_CLASSES, SIDEBAR_ROW_SLOT_CLASSES, SIDEBAR_SPLIT_ROW_CLASSES } from "@/components/AppSidebar/SidebarRow";
import ViewsSection from "@/components/AppSidebar/ViewsSection";
import { AppSidebarProvider } from "@/contexts/AppSidebarContext";
import { MemoFilterProvider } from "@/contexts/MemoFilterContext";

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string, params?: { name?: string }) => (params?.name ? `${key} ${params.name}` : key),
}));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => ({ name: "users/1" }) }));
vi.mock("@/hooks/useUserQueries", () => ({
  userKeys: { memoViews: (name?: string) => ["memoViews", name] },
  useMemoViews: () => ({
    data: [{ name: "users/1/memoViews/abc", title: "Last week", filter: "pinned" }],
    isPending: false,
    isError: false,
  }),
}));

const renderViewsSection = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/"]}>
        <AppSidebarProvider>
          <MemoFilterProvider>
            <ViewsSection />
          </MemoFilterProvider>
        </AppSidebarProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe("ViewsSection", () => {
  it("frames the full split row on label focus while keeping the menu trigger as its own focus stop", () => {
    renderViewsSection();

    const labelButton = screen.getByRole("button", { name: "Last week" });
    const row = labelButton.parentElement as HTMLElement;
    const menuTrigger = screen.getByRole("button", { name: "common.edit-name Last week" });

    // The outer wrapper carries the shared split-row box, reserved 1px border, full-row focus
    // selector, and 3px trailing padding so the 20px menu trigger stays on the action axis.
    expect(row).toHaveClass(...SIDEBAR_SPLIT_ROW_CLASSES.split(" "), "pe-[3px]");
    expect(row).toHaveClass(
      "w-full",
      "rounded-(--mu-row-radius)",
      "border",
      "border-transparent",
      "has-[[data-sidebar-row-label]:focus-visible]:border-mu-focus",
    );

    // Focusing the label lights the full row wrapper instead of a narrower inner rectangle.
    expect(labelButton).toHaveAttribute("data-sidebar-row-label");
    expect(labelButton).toHaveClass("outline-none");
    expect(labelButton).not.toHaveClass("border", "mu-focus", "focus-visible:border-mu-focus");
    expect(labelButton.firstElementChild).toHaveClass(...SIDEBAR_ROW_SLOT_CLASSES.split(" "));

    // The ⋯ trigger stays an independent focus stop and does not trigger the full-row border.
    expect(menuTrigger).not.toHaveAttribute("data-sidebar-row-label");
    expect(menuTrigger).toHaveClass(...SIDEBAR_ROW_SLOT_BUTTON_CLASSES.split(" "));
  });

  it("keeps click targets, checked state, and row menu actions working independently", async () => {
    renderViewsSection();

    const labelButton = screen.getByRole("button", { name: "Last week" });
    const row = labelButton.parentElement as HTMLElement;
    const menuTrigger = screen.getByRole("button", { name: "common.edit-name Last week" });

    expect(row).not.toHaveAttribute("data-checked");
    fireEvent.click(labelButton);
    expect(row).toHaveAttribute("data-checked");
    expect(row).toHaveClass("before:bg-mu-primary");
    expect(labelButton).toHaveAttribute("aria-pressed", "true");

    // Opening the ⋯ menu does not toggle the selected view.
    fireEvent.click(menuTrigger);
    expect(await screen.findByRole("menuitem", { name: "common.edit" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "common.delete" })).toBeInTheDocument();
    expect(row).toHaveAttribute("data-checked");
  });
});
