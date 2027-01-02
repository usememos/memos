import { render, screen } from "@testing-library/react";
import { HashIcon } from "lucide-react";
import { describe, expect, it, vi } from "vitest";
import SidebarRow, {
  SIDEBAR_ROW_BOX_CLASSES,
  SIDEBAR_ROW_COUNT_RAIL_CLASSES,
  SIDEBAR_ROW_SLOT_BUTTON_CLASSES,
  SIDEBAR_ROW_SLOT_CLASSES,
  SIDEBAR_SPLIT_ROW_CLASSES,
} from "@/components/AppSidebar/SidebarRow";
import SidebarSection, { SIDEBAR_SECTION_CONTENT_CLASSES } from "@/components/AppSidebar/SidebarSection";
import TagTree from "@/components/TagTree";

vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));

/**
 * Tag rows drifted off the rail's row grammar once already (they were 26px/12px against
 * everything else's 30px/13px). These lock the shared box: the sizes must come from
 * `SIDEBAR_ROW_BOX_CLASSES`, not from values copied into each list.
 */
const boxClasses = SIDEBAR_ROW_BOX_CLASSES.split(" ");

describe("sidebar row grammar", () => {
  it("gives every content section the same title and row rhythm", () => {
    render(
      <SidebarSection label="Statistics">
        <SidebarRow label="August 2026" />
      </SidebarSection>,
    );

    const heading = screen.getByRole("heading", { name: "Statistics", level: 2 });
    // The header is one type step below the 13px rows it labels, on the same 28px box as a row.
    expect(heading).toHaveClass("mu-label-xs");
    expect(heading.parentElement).toHaveClass("h-7", "pe-1");
    expect(screen.getByRole("button", { name: "August 2026" }).parentElement).toHaveClass(...SIDEBAR_SECTION_CONTENT_CLASSES.split(" "));
  });

  it("gives a nav row the shared row box", () => {
    render(<SidebarRow icon={HashIcon} label="Tasks" count={3} />);

    const row = screen.getByRole("button", { name: "Tasks3" });
    expect(row).toHaveClass(...boxClasses);
    expect(row).toHaveClass("mu-s-md", "h-(--mu-row-height)", "w-full", "gap-1", "rounded-(--mu-row-radius)", "px-2", "mu-label-sm");
    expect(row).not.toHaveClass("-mx-1");
    // Icon in the shared slot and count in the shared rail, so every list — nav rows,
    // views, tags in both modes — keeps its icons and digits on the same vertical lines.
    expect(row.firstElementChild).toHaveClass(...SIDEBAR_ROW_SLOT_CLASSES.split(" "));
    expect(row.firstElementChild).toHaveClass("size-5");
    expect(row.firstElementChild?.firstElementChild).toHaveClass("mu-icon");
    expect(screen.getByText("3")).toHaveClass(...SIDEBAR_ROW_COUNT_RAIL_CLASSES.split(" "));
  });

  it("keeps compact controls at a 24px hit target without layout margins", () => {
    expect(SIDEBAR_ROW_SLOT_BUTTON_CLASSES).toContain("after:-inset-0.5");
    expect(SIDEBAR_ROW_SLOT_BUTTON_CLASSES).toContain("after:content-['']");
    expect(SIDEBAR_ROW_SLOT_BUTTON_CLASSES).not.toContain("-mx-1");
  });

  it("gives tag tree rows the same box as a nav row", () => {
    render(
      <TagTree
        tagAmounts={[
          ["a", 2],
          ["a/b", 1],
        ]}
        scope="home"
        onTagClick={vi.fn()}
      />,
    );

    for (const item of screen.getAllByRole("treeitem")) {
      expect(item).toHaveClass(
        ...SIDEBAR_SPLIT_ROW_CLASSES.split(" "),
        "border",
        "border-transparent",
        "has-[[data-sidebar-row-label]:focus-visible]:border-mu-focus",
      );
    }
    expect(document.querySelector(".lucide-chevron-right")).toHaveClass("me-auto");

    const branchDisclosure = screen.getByRole("button", { name: "common.expand-name" });
    const branchLabel = screen.getByText("a").closest("button") as HTMLButtonElement;
    expect(branchDisclosure).not.toHaveAttribute("data-sidebar-row-label");
    expect(branchDisclosure).toHaveClass("mu-focus", "focus-visible:border-mu-focus", "-ms-px", "me-px");
    expect(branchLabel).toHaveAttribute("data-sidebar-row-label");
    expect(branchLabel).toHaveClass("outline-none");
    expect(branchLabel).not.toHaveClass("border", "mu-focus", "focus-visible:border-mu-focus");
  });

  it("indents nested tags by the same step the memo outline uses", () => {
    render(
      <TagTree
        tagAmounts={[
          ["a", 2],
          ["a/b", 1],
        ]}
        // The active tag keeps the nested row expanded into view.
        activeTag="a/b"
        scope="home"
        onTagClick={vi.fn()}
      />,
    );

    const [root, child] = screen.getAllByRole("treeitem");
    expect(root).toHaveStyle({ paddingInlineStart: "8px" });
    expect(child).toHaveStyle({ paddingInlineStart: "20px" });
  });
});
