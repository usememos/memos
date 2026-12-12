import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SpaceSwitcher from "@/components/AppSidebar/SpaceSwitcher";
import { getCollectionCreator, ROUTES, resolveCollectionRoute } from "@/router/routes";

const state = vi.hoisted(() => ({
  currentUser: { name: "users/steven", username: "steven", displayName: "Steven", avatarUrl: "" } as
    | { name: string; username: string; displayName: string; avatarUrl: string }
    | undefined,
  spaces: [
    { name: "spaces/product", title: "Product", description: "" },
    { name: "spaces/research", title: "Research", description: "" },
  ],
  selectedSpace: undefined as { name: string; title: string; description: string } | undefined,
  selectedSpaceName: undefined as string | undefined,
  selectSpace: vi.fn(),
  setMobileOpen: vi.fn(),
  showErrorToast: vi.fn(),
}));

vi.mock("@/lib/toast", () => ({
  showErrorToast: (...args: unknown[]) => state.showErrorToast(...args),
}));

vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ generalSetting: {} }) }));
vi.mock("@/hooks/useCurrentUser", () => ({
  default: () => state.currentUser,
}));
vi.mock("@/hooks/useUserQueries", () => ({
  useUser: () => ({ data: { name: "users/alice", username: "alice", displayName: "Alice", avatarUrl: "" } }),
  useNotifications: () => ({ data: [] }),
}));
vi.mock("@/contexts/AppSidebarContext", () => ({ useAppSidebar: () => ({ setMobileOpen: state.setMobileOpen }) }));
vi.mock("@/components/CreateSpaceDialog", () => ({
  default: ({ open, onCreated }: { open: boolean; onCreated?: (space: (typeof state.spaces)[number]) => void }) =>
    open ? (
      <div role="dialog">
        <button type="button" onClick={() => onCreated?.(state.spaces[0])}>
          Complete create
        </button>
      </div>
    ) : null,
}));
vi.mock("@/contexts/SpaceContext", () => ({
  useSpaceContext: () => {
    const location = useLocation();
    const route = resolveCollectionRoute(location.pathname);
    return {
      ...state,
      creatorUsername:
        route.pathname === ROUTES.EXPLORE
          ? undefined
          : (getCollectionCreator(location.search) ?? (route.pathname === ROUTES.HOME ? state.currentUser?.username : undefined)),
      duplicateSpaceTitles: new Set<string>(),
      isLoadingSpaces: false,
      isSpacesError: false,
    };
  },
}));
vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));

const renderAt = (path = "/", size: "md" | "header" = "md") => {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: (
          <aside>
            <SpaceSwitcher size={size} />
          </aside>
        ),
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
};

const openSwitcher = () => fireEvent.click(screen.getByRole("button", { name: /space.switch:/ }));

describe("SpaceSwitcher", () => {
  beforeEach(() => {
    window.localStorage.clear();
    state.currentUser = { name: "users/steven", username: "steven", displayName: "Steven", avatarUrl: "" };
    state.spaces = [
      { name: "spaces/product", title: "Product", description: "" },
      { name: "spaces/research", title: "Research", description: "" },
    ];
    state.selectedSpace = undefined;
    state.selectedSpaceName = undefined;
    state.selectSpace.mockClear();
    state.setMobileOpen.mockClear();
    state.showErrorToast.mockClear();
  });

  it("names Home in the title and lists Home, Explore and every Space as one list of places", () => {
    renderAt();
    const trigger = screen.getByRole("button", { name: "space.switch: common.home" });
    expect(trigger).toHaveAttribute("title", "common.home");
    // The title's mark is a bare 20px glyph, like the wordmark's bird: no tile behind it.
    const glyph = trigger.querySelector("svg.lucide-house") as SVGElement;
    expect(glyph).toHaveClass("size-5");
    expect(glyph.parentElement?.className).not.toMatch(/\bbg-/);
    openSwitcher();
    const places = within(screen.getByRole("navigation", { name: "space.switch" }));
    expect(places.getAllByRole("link").map((link) => link.textContent)).toEqual(["common.home", "common.explore", "Product", "Research"]);
    expect(places.getByRole("link", { name: "common.home" })).toHaveAttribute("aria-current", "page");
    expect(places.getByRole("link", { name: "common.explore" })).not.toHaveAttribute("aria-current");
    expect(places.getByRole("link", { name: "Product" })).toHaveAttribute("href", "/spaces/product");
    expect(places.getByRole("link", { name: "Product" })).not.toHaveAttribute("aria-current");
    // Fixed labels carry no tooltip repeating them; a Space's name, which a row may cut off, does.
    expect(places.getByRole("link", { name: "common.home" })).not.toHaveAttribute("title");
    expect(places.getByRole("link", { name: "Product" })).toHaveAttribute("title", "Product");
    // The current row is filled and a hovered one is paler, with 2px between rows, so the two never fuse.
    expect(places.getByRole("link", { name: "common.home" })).toHaveClass("aria-[current=page]:bg-mu-hover", "hover:bg-mu-hover/65");
    expect(screen.getByRole("navigation", { name: "space.switch" })).toHaveClass("flex-col", "gap-0.5");
    // The Spaces are rows of the list itself: no picker to open, no "all spaces" entry.
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "space.create" })).toHaveClass("mu-button-icon", "mu-s-xs");
  });

  it("walks the places with the arrow keys", () => {
    renderAt();
    openSwitcher();
    const places = screen.getByRole("navigation", { name: "space.switch" });
    const links = within(places).getAllByRole("link");
    links[0].focus();
    fireEvent.keyDown(links[0], { key: "ArrowDown" });
    expect(links[1]).toHaveFocus();
    fireEvent.keyDown(links[1], { key: "End" });
    expect(links[3]).toHaveFocus();
    fireEvent.keyDown(links[3], { key: "ArrowDown" });
    expect(links[0]).toHaveFocus();
    fireEvent.keyDown(links[0], { key: "ArrowUp" });
    expect(links[3]).toHaveFocus();
  });

  it("drops the Spaces heading when it would name nothing", () => {
    state.spaces = [];
    renderAt("/?creator=alice");
    openSwitcher();
    expect(screen.queryByText("space.spaces")).not.toBeInTheDocument();
  });

  it("holds places only: the account menu lives in the sidebar footer", () => {
    renderAt();
    openSwitcher();
    const panel = within(screen.getByRole("dialog"));
    for (const name of ["common.settings", "common.archived", "common.about", "common.inbox"]) {
      expect(panel.queryByRole("link", { name })).not.toBeInTheDocument();
    }
    expect(panel.queryByRole("button", { name: "common.sign-out" })).not.toBeInTheDocument();
  });

  it("goes to the chosen place and closes the list", async () => {
    const router = renderAt("/");
    openSwitcher();
    fireEvent.click(screen.getByRole("link", { name: "common.explore" }));
    expect(router.state.location.pathname).toBe("/explore");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    openSwitcher();
    expect(screen.getByRole("link", { name: "common.explore" })).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByRole("link", { name: "common.home" }));
    expect(router.state.location.pathname).toBe("/");
    expect(router.state.location.search).toBe("");
    expect(state.setMobileOpen).not.toHaveBeenCalled();
  });

  it("changes place while preserving the view and other query parameters", () => {
    const router = renderAt("/calendar/2026/09?filter=tag%3Awork");
    openSwitcher();
    expect(screen.getByRole("link", { name: "common.explore" })).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByRole("link", { name: "common.home" }));
    expect(router.state.location.pathname).toBe("/calendar/2026/09");
    expect(new URLSearchParams(router.state.location.search).get("creator")).toBe("steven");
    expect(new URLSearchParams(router.state.location.search).get("filter")).toBe("tag:work");

    openSwitcher();
    expect(screen.getByRole("link", { name: "common.home" })).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByRole("link", { name: "common.explore" }));
    expect(new URLSearchParams(router.state.location.search).get("creator")).toBeNull();
    expect(new URLSearchParams(router.state.location.search).get("filter")).toBe("tag:work");
  });

  it("enters a Space's timeline without the creator", async () => {
    const router = renderAt("/?creator=alice");
    openSwitcher();
    expect(screen.queryByRole("button", { name: "space.create" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Product" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/spaces/product"));
    expect(router.state.location.search).toBe("");
    expect(state.setMobileOpen).not.toHaveBeenCalled();
  });

  it.each([
    { path: "/spaces/product", home: "/", explore: "/explore" },
    { path: "/spaces/product/calendar/2026/09", home: "/calendar/2026/09?creator=steven", explore: "/calendar/2026/09" },
  ])("keeps Home and Explore inside a Space as the ways out of it: $path", ({ path, home, explore }) => {
    state.selectedSpaceName = "spaces/product";
    state.selectedSpace = state.spaces[0];
    renderAt(path);
    expect(screen.getByRole("button", { name: "space.switch: Product" })).toBeInTheDocument();
    openSwitcher();
    expect(screen.getByRole("link", { name: "common.home" })).toHaveAttribute("href", home);
    expect(screen.getByRole("link", { name: "common.explore" })).toHaveAttribute("href", explore);
    expect(screen.getByRole("link", { name: "common.home" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "common.explore" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "Product" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "space.create" })).toBeInTheDocument();
  });

  it("uses the selected author in the trigger and marks no place on another person's memos", () => {
    state.selectedSpaceName = "spaces/product";
    state.selectedSpace = state.spaces[0];
    renderAt("/spaces/product/map?creator=alice", "header");
    const trigger = screen.getByRole("button", { name: "space.switch: Alice / Product" });
    // With a Space selected, the creator shows as an avatar only; its name stays in the tooltip.
    expect(trigger).toHaveAttribute("title", "Alice / Product");
    expect(within(trigger).queryByText("Alice")).not.toBeInTheDocument();
    expect(within(trigger).getByText("Product")).toHaveClass("truncate");
    expect(trigger).toHaveClass("h-7", "gap-1", "px-[7px]");
    // The mark fills a row's 20px slot and the name follows 4px on, so the title starts on the rows' label rail.
    expect(within(trigger).getByText("Product").parentElement).toHaveClass("gap-1");
    expect(trigger.querySelector(".rounded-full")).toHaveClass("size-[18px]");
    expect(trigger.querySelector(".rounded-full")?.parentElement).toHaveClass("size-5");
    openSwitcher();
    const places = within(screen.getByRole("navigation", { name: "space.switch" }));
    for (const link of places.getAllByRole("link")) expect(link).not.toHaveAttribute("aria-current");
    expect(places.getByRole("link", { name: "common.home" })).toHaveAttribute("href", "/map?creator=steven");
    expect(screen.queryByRole("button", { name: "space.create" })).not.toBeInTheDocument();
  });

  it("lists a Space the user is viewing without being a member of", () => {
    state.selectedSpaceName = "spaces/guestbook";
    state.selectedSpace = { name: "spaces/guestbook", title: "Guestbook", description: "" };
    renderAt("/spaces/guestbook");
    openSwitcher();
    expect(screen.getByRole("link", { name: "Guestbook" })).toHaveAttribute("aria-current", "page");
  });

  it("treats an explicit current creator as Home", () => {
    renderAt("/calendar/2026/09?creator=steven");
    expect(screen.getByRole("button", { name: "space.switch: common.home" })).toBeInTheDocument();
    openSwitcher();
    expect(screen.getByRole("link", { name: "common.home" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "space.create" })).toBeInTheDocument();
  });

  it.each(["/setting", "/inbox", "/memos/123"])("marks no place on a page outside the collections: %s", (path) => {
    renderAt(path);
    // No place to name there either, so the title stays the brand.
    expect(screen.getByRole("button", { name: "space.switch: common.memos" })).toBeInTheDocument();
    openSwitcher();
    expect(screen.getByRole("link", { name: "common.home" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("link", { name: "common.explore" })).toHaveAttribute("href", "/explore");
    for (const link of within(screen.getByRole("navigation", { name: "space.switch" })).getAllByRole("link")) {
      expect(link).not.toHaveAttribute("aria-current");
    }
  });

  it("returns guests from a creator to Explore without showing private places", () => {
    state.currentUser = undefined;
    const router = renderAt("/?creator=alice");
    openSwitcher();
    const places = within(screen.getByRole("navigation", { name: "space.switch" }));
    expect(places.getAllByRole("link").map((link) => link.textContent)).toEqual(["common.explore"]);
    expect(screen.queryByText("space.spaces")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "space.create" })).not.toBeInTheDocument();
    fireEvent.click(places.getByRole("link", { name: "common.explore" }));
    expect(router.state.location.pathname).toBe("/explore");
    expect(router.state.location.search).toBe("");
  });

  it("names Explore in the title for a signed-in user, with its compass", () => {
    renderAt("/explore");
    const trigger = screen.getByRole("button", { name: "space.switch: common.explore" });
    expect(trigger).toHaveTextContent("common.explore");
    expect(trigger.querySelector("svg.lucide-compass")).toHaveClass("size-5");
  });

  it("gives guests on Explore their one place, under the instance's own name", () => {
    state.currentUser = undefined;
    renderAt("/explore");
    // A guest has nowhere else to be, so the title is the brand, not a place.
    expect(screen.getByRole("button", { name: "space.switch: common.memos" })).toBeInTheDocument();
    openSwitcher();
    const links = within(screen.getByRole("navigation", { name: "space.switch" })).getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("aria-current", "page");
  });

  it("keeps the popup aligned to the sidebar rail and opens Space creation", () => {
    renderAt();
    const trigger = screen.getByRole("button", { name: /space.switch:/ });
    const sidebar = trigger.closest("aside") as HTMLElement;
    vi.spyOn(sidebar, "getBoundingClientRect").mockReturnValue({ left: 0, right: 223, width: 223 } as DOMRect);
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({ left: 12, right: 143, width: 131 } as DOMRect);
    openSwitcher();
    expect(document.querySelector(".mu-popover-popup")).toHaveStyle({ width: "199px" });
    fireEvent.click(screen.getByRole("button", { name: "space.create" }));
    fireEvent.click(screen.getByRole("button", { name: "Complete create" }));
    expect(state.selectSpace).toHaveBeenCalledWith(state.spaces[0]);
  });

  it.each(["md", "header"] as const)("keeps the %s places popup fixed after positioning, with no scroll area of its own", async (size) => {
    renderAt("/", size);
    openSwitcher();
    const popup = await screen.findByRole("dialog");
    const positioner = popup.parentElement as HTMLElement;
    await waitFor(() => {
      expect(positioner.style.opacity).not.toBe("0");
      expect(positioner.style.position).toBe("fixed");
    });
    expect(popup.querySelector("[class*=overflow-y-auto]")).toBeNull();
  });

  it("renders spaces in saved order while keeping Home and Explore fixed", () => {
    state.spaces = [
      { name: "spaces/product", title: "Product", description: "" },
      { name: "spaces/research", title: "Research", description: "" },
      { name: "spaces/ops", title: "Ops", description: "" },
    ];
    window.localStorage.setItem("memos-space-order:users/steven", JSON.stringify(["spaces/ops", "spaces/product"]));
    renderAt();
    openSwitcher();
    const places = within(screen.getByRole("navigation", { name: "space.switch" }));
    expect(places.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "common.home",
      "common.explore",
      "Ops",
      "Product",
      "Research",
    ]);
  });

  it("reorders spaces via grip keyboard arrows and Alt+Arrow on space links without breaking link navigation", () => {
    renderAt();
    openSwitcher();
    const places = within(screen.getByRole("navigation", { name: "space.switch" }));
    const grips = places.getAllByRole("button", { name: "editor.attachments.reorder" });
    expect(grips).toHaveLength(2);

    // ArrowDown on the first grip moves Product below Research and preserves focus on Product's grip.
    grips[0].focus();
    fireEvent.keyDown(grips[0], { key: "ArrowDown" });
    expect(places.getAllByRole("link").map((link) => link.textContent)).toEqual(["common.home", "common.explore", "Research", "Product"]);
    expect(grips[0]).toHaveFocus();
    expect(screen.getByText("editor.attachments.reorder (2/2)")).toHaveAttribute("aria-live", "polite");
    expect(JSON.parse(window.localStorage.getItem("memos-space-order:users/steven") ?? "[]")).toEqual([
      "spaces/research",
      "spaces/product",
    ]);

    // Normal ArrowDown on links still walks the focus chain rather than reordering.
    const linksAfterGrip = places.getAllByRole("link");
    linksAfterGrip[2].focus();
    fireEvent.keyDown(linksAfterGrip[2], { key: "ArrowDown" });
    expect(linksAfterGrip[3]).toHaveFocus();
    expect(places.getAllByRole("link").map((link) => link.textContent)).toEqual(["common.home", "common.explore", "Research", "Product"]);

    // Alt+ArrowUp on the last Space link moves Product back above Research and keeps focus on the link.
    fireEvent.keyDown(linksAfterGrip[3], { key: "ArrowUp", altKey: true });
    expect(places.getAllByRole("link").map((link) => link.textContent)).toEqual(["common.home", "common.explore", "Product", "Research"]);
    expect(places.getByRole("link", { name: "Product" })).toHaveFocus();
    expect(screen.getByText("editor.attachments.reorder (1/2)")).toHaveAttribute("aria-live", "polite");
    expect(JSON.parse(window.localStorage.getItem("memos-space-order:users/steven") ?? "[]")).toEqual([
      "spaces/product",
      "spaces/research",
    ]);
  });

  it("shows error toast, omits announcement, and clears pending focus when persistence fails on keyboard move", () => {
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    try {
      renderAt();
      openSwitcher();
      const places = within(screen.getByRole("navigation", { name: "space.switch" }));
      const grips = places.getAllByRole("button", { name: "editor.attachments.reorder" });
      grips[0].focus();
      fireEvent.keyDown(grips[0], { key: "ArrowDown" });
      expect(state.showErrorToast).toHaveBeenCalledWith("error.title");
      expect(places.getAllByRole("link").map((link) => link.textContent)).toEqual(["common.home", "common.explore", "Product", "Research"]);
      expect(screen.queryByText(/editor\.attachments\.reorder \(/)).not.toBeInTheDocument();
    } finally {
      Storage.prototype.setItem = originalSetItem;
    }
  });

  it("reorders spaces via pointer drag on the reorder grip handle without interfering with link drag or zero-move taps", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    try {
      const router = renderAt();
      openSwitcher();
      const placesEl = screen.getByRole("navigation", { name: "space.switch" });
      const rows = [...placesEl.querySelectorAll<HTMLElement>("[data-reorder-position]")];
      const container = rows[0].parentElement as HTMLElement;
      vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
        left: 0,
        top: 0,
        right: 200,
        bottom: 60,
        width: 200,
        height: 60,
      } as DOMRect);
      vi.spyOn(rows[0], "getBoundingClientRect").mockReturnValue({
        left: 0,
        top: 0,
        right: 200,
        bottom: 28,
        width: 200,
        height: 28,
      } as DOMRect);
      vi.spyOn(rows[1], "getBoundingClientRect").mockReturnValue({
        left: 0,
        top: 30,
        right: 200,
        bottom: 58,
        width: 200,
        height: 28,
      } as DOMRect);

      // Pointer drag/click starting on the Space link body does not reorder and navigates immediately.
      const researchLink = within(placesEl).getByRole("link", { name: "Research" });
      fireEvent.pointerDown(researchLink, { pointerId: 3, button: 0, clientX: 60, clientY: 44, pointerType: "mouse" });
      fireEvent.pointerMove(window, { pointerId: 3, clientX: 60, clientY: 14, pointerType: "mouse" });
      fireEvent.pointerUp(window, { pointerId: 3, clientX: 60, clientY: 14, pointerType: "mouse" });
      fireEvent.click(researchLink);
      await waitFor(() => expect(router.state.location.pathname).toBe("/spaces/research"));

      // Reopen switcher to test grip interactions on the same ordered list.
      openSwitcher();
      const reopenedPlaces = screen.getByRole("navigation", { name: "space.switch" });
      const reopenedRows = [...reopenedPlaces.querySelectorAll<HTMLElement>("[data-reorder-position]")];
      const reopenedContainer = reopenedRows[0].parentElement as HTMLElement;
      vi.spyOn(reopenedContainer, "getBoundingClientRect").mockReturnValue({
        left: 0,
        top: 0,
        right: 200,
        bottom: 60,
        width: 200,
        height: 60,
      } as DOMRect);
      vi.spyOn(reopenedRows[0], "getBoundingClientRect").mockReturnValue({
        left: 0,
        top: 0,
        right: 200,
        bottom: 28,
        width: 200,
        height: 28,
      } as DOMRect);
      vi.spyOn(reopenedRows[1], "getBoundingClientRect").mockReturnValue({
        left: 0,
        top: 30,
        right: 200,
        bottom: 58,
        width: 200,
        height: 28,
      } as DOMRect);

      // Zero-distance press & release on the grip leaves order untouched.
      const grips = within(reopenedPlaces).getAllByRole("button", { name: "editor.attachments.reorder" });
      fireEvent.pointerDown(grips[0], { pointerId: 1, button: 0, clientX: 180, clientY: 14, pointerType: "mouse" });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 180, clientY: 14, pointerType: "mouse" });
      expect(
        within(reopenedPlaces)
          .getAllByRole("link")
          .map((link) => link.textContent),
      ).toEqual(["common.home", "common.explore", "Product", "Research"]);

      fireEvent.pointerDown(grips[0], { pointerId: 2, button: 0, clientX: 180, clientY: 14, pointerType: "mouse" });
      fireEvent.pointerMove(window, { pointerId: 2, clientX: 180, clientY: 44, pointerType: "mouse" });
      // Drag ghost uses physical left-0 so viewport translate coordinates align in both LTR and RTL.
      const ghost = document.body.querySelector(".fixed.left-0.top-0");
      expect(ghost).not.toBeNull();
      expect(ghost).toHaveTextContent("Product");
      // Secondary press while dragging + subsequent move re-render still tracks and renders the original Space.
      fireEvent.pointerDown(grips[1], { pointerId: 3, button: 0, clientX: 180, clientY: 44, pointerType: "mouse" });
      fireEvent.pointerMove(window, { pointerId: 2, clientX: 180, clientY: 20, pointerType: "mouse" });
      expect(document.body.querySelector(".fixed.left-0.top-0")).toHaveTextContent("Product");
      expect(ghost).toHaveStyle({ translate: "0px 6px" });
      fireEvent.pointerMove(window, { pointerId: 2, clientX: 180, clientY: 44, pointerType: "mouse" });
      fireEvent.pointerUp(window, { pointerId: 2, clientX: 180, clientY: 44, pointerType: "mouse" });

      expect(
        within(reopenedPlaces)
          .getAllByRole("link")
          .map((link) => link.textContent),
      ).toEqual(["common.home", "common.explore", "Research", "Product"]);
      expect(screen.getByText("editor.attachments.reorder (2/2)")).toHaveAttribute("aria-live", "polite");
      expect(JSON.parse(window.localStorage.getItem("memos-space-order:users/steven") ?? "[]")).toEqual([
        "spaces/research",
        "spaces/product",
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps non-member viewed space unmovable even when member spaces are reorderable", () => {
    state.selectedSpaceName = "spaces/guestbook";
    state.selectedSpace = { name: "spaces/guestbook", title: "Guestbook", description: "" };
    renderAt("/spaces/guestbook");
    openSwitcher();
    const places = within(screen.getByRole("navigation", { name: "space.switch" }));
    expect(places.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "common.home",
      "common.explore",
      "Product",
      "Research",
      "Guestbook",
    ]);
    // Only the 2 member spaces get reorder grips; Guestbook does not.
    expect(places.getAllByRole("button", { name: "editor.attachments.reorder" })).toHaveLength(2);
    expect(places.getByRole("link", { name: "Guestbook" }).parentElement).toHaveAttribute("aria-label", "space.switch");
  });

  it("omits reorder handles for a guest user", () => {
    state.currentUser = undefined;
    renderAt("/explore");
    openSwitcher();
    expect(screen.queryByRole("button", { name: /editor\.attachments\.reorder/ })).not.toBeInTheDocument();
  });

  it("omits reorder handles when signed-in user has only one space", () => {
    state.spaces = [{ name: "spaces/product", title: "Product", description: "" }];
    renderAt("/");
    openSwitcher();
    expect(screen.queryByRole("button", { name: /editor\.attachments\.reorder/ })).not.toBeInTheDocument();
  });

  it("aborts drag commit cleanly without moving another Space if member list changes mid-drag", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    try {
      const router = renderAt("/");
      openSwitcher();
      const placesEl = screen.getByRole("navigation", { name: "space.switch" });
      const rows = [...placesEl.querySelectorAll<HTMLElement>("[data-reorder-position]")];
      const container = rows[0].parentElement as HTMLElement;
      vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
        left: 0,
        top: 0,
        right: 200,
        bottom: 60,
        width: 200,
        height: 60,
      } as DOMRect);
      vi.spyOn(rows[0], "getBoundingClientRect").mockReturnValue({
        left: 0,
        top: 0,
        right: 200,
        bottom: 28,
        width: 200,
        height: 28,
      } as DOMRect);
      vi.spyOn(rows[1], "getBoundingClientRect").mockReturnValue({
        left: 0,
        top: 30,
        right: 200,
        bottom: 58,
        width: 200,
        height: 28,
      } as DOMRect);

      const grips = within(placesEl).getAllByRole("button", { name: "editor.attachments.reorder" });
      fireEvent.pointerDown(grips[0], { pointerId: 1, button: 0, clientX: 180, clientY: 14, pointerType: "mouse" });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 180, clientY: 44, pointerType: "mouse" });

      // Simulate member spaces updating mid-drag (e.g. background query removes Product and adds Ops).
      state.spaces = [
        { name: "spaces/research", title: "Research", description: "" },
        { name: "spaces/ops", title: "Ops", description: "" },
      ];
      await act(async () => {
        await router.navigate("/?refresh=1");
      });

      fireEvent.pointerUp(window, { pointerId: 1, clientX: 180, clientY: 44, pointerType: "mouse" });
      expect(window.localStorage.getItem("memos-space-order:users/steven")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
