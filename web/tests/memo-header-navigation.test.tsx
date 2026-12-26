import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import MemoHeader from "@/components/MemoView/components/MemoHeader";
import { SpaceProvider } from "@/contexts/SpaceContext";
import i18n from "@/i18n";
import { Visibility } from "@/types/proto/api/memo_service_pb";

const state = vi.hoisted(() => ({
  creator: undefined as { username: string; displayName: string; avatarUrl: string } | undefined,
  currentUser: undefined as { name: string } | undefined,
  isEditing: false,
  isArchived: false,
  blur: { hidden: false } as { hidden: boolean; toggle?: () => void },
  visibility: undefined as Visibility | undefined,
  spaces: [] as { name: string; title: string }[],
}));

vi.mock("@/components/RelativeTime", () => ({
  default: () => <>time</>,
}));

// The menu owns its trigger's look now (see memo-action-menu.test.tsx); the header only places it.
vi.mock("@/components/MemoActionMenu", () => ({
  default: () => (
    <button type="button" aria-label="memo-actions">
      Memo actions
    </button>
  ),
}));

vi.mock("@/components/MemoReactionListView", () => ({
  // The header supplies the picker's trigger; the mock renders it with the picker's label.
  ReactionSelector: ({ trigger }: { trigger: React.ReactElement<{ "aria-label"?: string }> }) =>
    React.cloneElement(trigger, { "aria-label": "add-reaction" }),
}));

vi.mock("@/components/UserAvatar", () => ({
  default: () => <span>avatar</span>,
}));

vi.mock("@/components/MemoView/components/MemoSpaceBadge", () => ({
  default: ({ spaceName }: { spaceName?: string }) => <span data-testid="memo-space">{spaceName}</span>,
}));
vi.mock("@/components/MemoView/components/MemoSpaceSelector", () => ({
  default: ({ memo }: { memo: { space?: string } }) => (
    <button type="button" aria-label="memo-space-selector">
      {memo.space}
    </button>
  ),
}));

vi.mock("@/contexts/NewMemoContext", () => ({
  useNewMemo: () => ({ newMemoName: undefined }),
}));

vi.mock("@/hooks/useCurrentUser", () => ({ default: () => state.currentUser }));
vi.mock("@/hooks/useSpaceQueries", () => ({
  useSpaces: () => ({ data: state.spaces }),
  useSpace: () => ({}),
}));

vi.mock("@/components/MemoView/MemoViewContext", () => ({
  useMemoViewContext: () => ({
    memo: { name: "memos/123", creator: "users/alice", visibility: state.visibility, pinned: false, space: "spaces/product" },
    creator: state.creator,
    currentUser: state.currentUser,
    parentPage: "/explore?filter=tagSearch%3Awork",
    isArchived: state.isArchived,
    readonly: false,
    pending: undefined,
    isEditing: state.isEditing,
    blur: state.blur,
    openEditor: vi.fn(),
  }),
  useMemoViewDerived: () => ({
    createTime: new Date("2026-08-26T00:00:00Z"),
    updateTime: undefined,
    displayTime: new Date("2026-08-26T00:00:00Z"),
    isDisplayingUpdatedTime: false,
    relativeTimeFormat: "auto",
  }),
}));

beforeAll(() => i18n.changeLanguage("en"));

const LocationProbe = () => {
  const location = useLocation();
  return (
    <output data-testid="location">
      {location.pathname}|{JSON.stringify(location.state)}
    </output>
  );
};

describe("MemoHeader navigation", () => {
  beforeEach(() => {
    state.creator = undefined;
    state.currentUser = undefined;
    state.isEditing = false;
    state.isArchived = false;
    state.visibility = Visibility.PRIVATE;
    state.spaces = [];
    state.blur = { hidden: false };
  });

  it("keeps focus on the same toggle when the action changes", () => {
    state.blur = {
      hidden: true,
      toggle: () => {
        state.blur.hidden = !state.blur.hidden;
      },
    };
    const header = () => (
      <MemoryRouter>
        <MemoHeader />
      </MemoryRouter>
    );
    const { rerender } = render(header());
    const button = screen.getByRole("button", { name: "Show content" });
    button.focus();
    fireEvent.click(button);
    rerender(header());
    expect(screen.getByRole("button", { name: "Blur content" })).toBe(button);
    expect(button).toHaveFocus();
    fireEvent.click(button);
    rerender(header());
    expect(button).toHaveAccessibleName("Show content");
  });

  it("shows the Space audience description only once the title is available", async () => {
    state.visibility = Visibility.SPACE;
    const header = () => (
      <MemoryRouter>
        <SpaceProvider>
          <MemoHeader showVisibility />
        </SpaceProvider>
      </MemoryRouter>
    );
    const { rerender } = render(header());
    fireEvent.click(screen.getByRole("button", { name: "Members" }));
    const popup = await screen.findByRole("dialog", { name: "Members" });
    expect(popup).not.toHaveAccessibleDescription();

    state.spaces = [{ name: "spaces/product", title: "Product" }];
    rerender(header());
    expect(popup).toHaveAccessibleDescription("Everyone in Product");
  });

  it("keeps the public audience description without a Space provider", async () => {
    state.visibility = Visibility.PUBLIC;
    render(
      <MemoryRouter>
        <MemoHeader showVisibility />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Public" }));
    expect(await screen.findByRole("dialog", { name: "Public" })).toHaveAccessibleDescription("Anyone, even signed out");
  });

  it("steps aside while the card edits in place", () => {
    state.currentUser = { name: "users/alice" };
    state.creator = { username: "alice", displayName: "Alice", avatarUrl: "" };
    state.isEditing = true;

    const { container } = render(
      <MemoryRouter>
        <MemoHeader showCreator showVisibility showSpace />
      </MemoryRouter>,
    );

    // The session's timestamp row is the header now: it leads with the creator and shows
    // the editable time, visibility and Space; reacting and the menu wait.
    expect(container).toBeEmptyDOMElement();
  });

  it("uses one compact interaction surface for memo header actions", () => {
    state.currentUser = { name: "users/alice" };

    render(
      <MemoryRouter>
        <MemoHeader />
      </MemoryRouter>,
    );

    const reaction = screen.getByRole("button", { name: "add-reaction" });
    const actions = screen.getByRole("button", { name: "memo-actions" });
    const actionRail = actions.closest('[data-slot="memo-header-actions"]');

    expect(actionRail).toHaveClass("items-center", "gap-1");
    // The header shows the picker only while the card is engaged or the picker is open, and its
    // trigger is the same 24px quiet square as the other header actions.
    expect(reaction.parentElement).toHaveClass("sm:group-focus-within:flex", "sm:has-[[data-popup-open]]:flex");
    expect(reaction).toHaveClass("mu-button", "mu-button-ghost", "mu-button-icon", "mu-s-sm");
    expect(reaction.className).not.toMatch(/border-none|rounded-full|ring-/);
  });

  it.each([false, true])("links the timestamp to the memo and preserves origin when showCreator=%s", (showCreator) => {
    if (showCreator) {
      state.creator = { username: "alice", displayName: "Alice", avatarUrl: "" };
    }

    render(
      <MemoryRouter initialEntries={["/explore?filter=tagSearch%3Awork"]}>
        <MemoHeader showCreator={showCreator} />
        <LocationProbe />
      </MemoryRouter>,
    );

    const timestamp = screen.getByRole("link", { name: "time" });
    expect(timestamp).toHaveAttribute("href", "/memos/123");
    if (showCreator) expect(screen.getByRole("link", { name: /Alice/ })).toHaveAttribute("href", "/?creator=alice");
    timestamp.focus();
    expect(timestamp).toHaveFocus();

    fireEvent.click(timestamp);
    expect(screen.getByTestId("location")).toHaveTextContent('/memos/123|{"from":"/explore?filter=tagSearch%3Awork"}');
  });

  it("shows the time as plain text on the memo's own page", () => {
    render(
      <MemoryRouter initialEntries={["/memos/123"]}>
        <MemoHeader />
      </MemoryRouter>,
    );

    expect(screen.queryByRole("link", { name: "time" })).not.toBeInTheDocument();
    expect(screen.getByText("time").closest("a, button")).toBeNull();
  });

  it("replaces the read-only Space pill with the author's space selector", () => {
    state.currentUser = { name: "users/alice" };
    render(
      <MemoryRouter>
        <MemoHeader showSpace />
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "memo-space-selector" })).toBeInTheDocument();
    expect(screen.queryByTestId("memo-space")).not.toBeInTheDocument();
  });

  it("shows the author's space selector with or without the Space metadata flag", () => {
    state.currentUser = { name: "users/alice" };
    const { rerender } = render(
      <MemoryRouter>
        <MemoHeader />
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "memo-space-selector" })).toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <MemoHeader showSpace />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "memo-space-selector" })).toBeInTheDocument();
  });

  it("keeps the author's space selector on an archived card", () => {
    state.currentUser = { name: "users/alice" };
    state.isArchived = true;
    render(
      <MemoryRouter>
        <MemoHeader showSpace />
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "memo-space-selector" })).toBeInTheDocument();
  });

  it("keeps another member's Space as a read-only pill", () => {
    state.currentUser = { name: "users/bob" };
    render(
      <MemoryRouter>
        <MemoHeader showSpace />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("memo-space")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "memo-space-selector" })).not.toBeInTheDocument();
  });

  it.each([false, true])("keeps the Space pill beside the timestamp when showCreator=%s", (showCreator) => {
    if (showCreator) {
      state.creator = { username: "alice", displayName: "Alice", avatarUrl: "" };
    }

    render(
      <MemoryRouter>
        <MemoHeader showCreator={showCreator} showSpace />
      </MemoryRouter>,
    );

    const timestamp = screen.getByRole("link", { name: "time" });
    const space = screen.getByTestId("memo-space");
    const metadata = space.closest('[data-slot="memo-header-meta"]');

    expect(metadata).toContainElement(timestamp);
    expect(space.closest("a, button")).toBeNull();
  });
});
