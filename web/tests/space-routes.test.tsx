import { Code, ConnectError } from "@connectrpc/connect";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveQuickFindSubmission } from "@/components/AppSidebar/QuickFindDialog";
import { getRouteActionPolicy, getSidebarRouteKind } from "@/components/AppSidebar/routes";
import { CalendarHeader } from "@/components/CalendarView/CalendarHeader";
import { resolveMemoDetailOrigin, resolveMemoParentPage } from "@/components/MemoView/navigation";
import Calendar from "@/pages/Calendar";
import {
  buildCollectionPath,
  collectionNavigationPath,
  getCreatorHomePath,
  getCreatorSwitchPath,
  getPlaceSwitchPath,
  getSpaceSwitchPath,
  normalizeExploreRouteSearch,
  resolveCollectionRoute,
} from "@/router/routes";
import { SpaceRoute } from "@/router/SpaceRoute";

const state = vi.hoisted(() => ({
  selectedSpaceName: "spaces/a",
  isSpaceReady: false,
  spaceError: null as ConnectError | null,
  retrySpace: vi.fn(),
}));
vi.mock("@/contexts/SpaceContext", () => ({ useSpaceContext: () => state }));
vi.mock("@/utils/i18n", async (original) => ({
  ...(await original<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));
vi.mock("@/components/CalendarView/CalendarView", () => ({ CalendarView: () => <p>calendar content</p> }));

beforeEach(() => {
  state.isSpaceReady = false;
  state.spaceError = null;
  state.retrySpace.mockClear();
});
describe("Space route contract", () => {
  it.each([
    ["/spaces/a", "explore"],
    ["/spaces/a/explore", "common"],
    ["/spaces/a/calendar/2026/09/06", "calendar"],
    ["/spaces/a/attachments", "attachments"],
    ["/spaces/a/archived", "common"],
    ["/spaces/a/unknown", "common"],
  ])("classifies %s as %s", (path, kind) => expect(getSidebarRouteKind(path)).toBe(kind));
  it("does not interpret unknown space routes or encoded slashes as global collections", () => {
    expect(resolveCollectionRoute("/spaces/a/unknown").isCollection).toBe(false);
    expect(resolveCollectionRoute("/spaces/a/archived").spaceName).toBeUndefined();
    expect(resolveCollectionRoute("/spaces/a%2Fb").isCollection).toBe(false);
    expect(resolveCollectionRoute("/spaces/A").spaceName).toBe("spaces/A");
    expect(buildCollectionPath("/calendar/2026/09", "spaces/A")).toBe("/spaces/A/calendar/2026/09");
  });
  it("preserves collection parameters but drops unrelated global page parameters on switching", () => {
    expect(getSpaceSwitchPath({ pathname: "/spaces/a", search: "?filter=tagSearch%3Ax" }, "spaces/b")).toBe(
      "/spaces/b?filter=tagSearch%3Ax",
    );
    expect(getSpaceSwitchPath({ pathname: "/setting", search: "?section=spaces" }, "spaces/b")).toBe("/spaces/b");
  });
  it("normalizes Explore route search: global Explore drops creator, Space timelines keep it", () => {
    expect(normalizeExploreRouteSearch("/explore", "?creator=alice&filter=tagSearch%3Awork")).toBe("?filter=tagSearch%3Awork");
    expect(normalizeExploreRouteSearch("/spaces/a", "?creator=alice&filter=tagSearch%3Awork")).toBe(
      "?creator=alice&filter=tagSearch%3Awork",
    );
    expect(normalizeExploreRouteSearch("/spaces/a", "")).toBe("");
  });
  it("gives a Space one timeline for every member", () => {
    expect(resolveCollectionRoute("/spaces/a")).toEqual({ spaceName: "spaces/a", pathname: "/explore", isCollection: true });
    expect(resolveCollectionRoute("/spaces/a/explore").isCollection).toBe(false);
    expect(resolveCollectionRoute("/spaces/a/Explore/").isCollection).toBe(false);
    for (const pathname of ["/", "/explore"]) {
      expect(buildCollectionPath(pathname, "spaces/a")).toBe("/spaces/a");
      expect(getSpaceSwitchPath({ pathname, search: "" }, "spaces/a")).toBe("/spaces/a");
    }
    // Leaving the Space returns to the personal Home, not to Explore.
    expect(getSpaceSwitchPath({ pathname: "/spaces/a", search: "" })).toBe("/");
    // Entering it from a creator's timeline drops the creator and keeps the filters.
    expect(getSpaceSwitchPath({ pathname: "/", search: "?creator=bob&filter=tagSearch%3Ax" }, "spaces/a")).toBe(
      "/spaces/a?filter=tagSearch%3Ax",
    );
    // No creator is carried out of or back into the timeline.
    expect(collectionNavigationPath("/calendar", { pathname: "/spaces/a", search: "" }, "alice")).toBe("/spaces/a/calendar");
    expect(collectionNavigationPath("/calendar", { pathname: "/spaces/a", search: "?creator=bob" }, "alice")).toBe(
      "/spaces/a/calendar?creator=bob",
    );
    expect(collectionNavigationPath("/", { pathname: "/spaces/a", search: "?creator=bob" }, "alice")).toBe("/spaces/a?creator=bob");
    expect(collectionNavigationPath("/", { pathname: "/spaces/a/calendar", search: "" }, "alice")).toBe("/spaces/a");
  });
  it("combines creator and Space independently across collection views", () => {
    const location = { pathname: "/spaces/a/calendar/2026/09", search: "?creator=alice&filter=tagSearch%3Awork" };
    expect(getCreatorSwitchPath(location, "steven")).toBe("/spaces/a/calendar/2026/09?creator=steven&filter=tagSearch%3Awork");
    expect(getCreatorSwitchPath(location)).toBe("/spaces/a/calendar/2026/09?filter=tagSearch%3Awork");
    expect(getSpaceSwitchPath(location, "spaces/b")).toBe("/spaces/b/calendar/2026/09?creator=alice&filter=tagSearch%3Awork");
    expect(collectionNavigationPath("/attachments", location)).toBe("/spaces/a/attachments?filter=tagSearch%3Awork&creator=alice");
    expect(getCreatorHomePath("alice")).toBe("/?creator=alice");
    expect(getCreatorHomePath("júlia")).toBe("/?creator=j%C3%BAlia");
  });
  it("leaves the Space for Home or Explore, keeping the collection view", () => {
    expect(getPlaceSwitchPath({ pathname: "/spaces/a", search: "" }, "steven")).toBe("/");
    expect(getPlaceSwitchPath({ pathname: "/spaces/a", search: "" })).toBe("/explore");
    const calendar = { pathname: "/spaces/a/calendar/2026/09", search: "?creator=alice&filter=tagSearch%3Awork" };
    expect(getPlaceSwitchPath(calendar, "steven")).toBe("/calendar/2026/09?creator=steven&filter=tagSearch%3Awork");
    expect(getPlaceSwitchPath(calendar)).toBe("/calendar/2026/09?filter=tagSearch%3Awork");
    expect(getPlaceSwitchPath({ pathname: "/", search: "?creator=alice" }, "steven")).toBe("/");
    // Pages outside the collections start at the place's timeline and carry nothing over.
    expect(getPlaceSwitchPath({ pathname: "/setting", search: "?tab=x", hash: "#account" }, "steven")).toBe("/");
    expect(getPlaceSwitchPath({ pathname: "/memos/123", search: "" })).toBe("/explore");
  });
  it("keeps personal Home and all-creator Explore distinct while changing views", () => {
    expect(getCreatorSwitchPath({ pathname: "/", search: "?filter=tagSearch%3Awork" })).toBe("/explore?filter=tagSearch%3Awork");
    expect(collectionNavigationPath("/calendar", { pathname: "/", search: "" }, "alice")).toBe("/calendar?creator=alice");
    expect(collectionNavigationPath("/calendar", { pathname: "/explore", search: "" }, "alice")).toBe("/calendar");
    expect(collectionNavigationPath("/", { pathname: "/calendar", search: "" }, "alice")).toBe("/explore");
    expect(collectionNavigationPath("/", { pathname: "/calendar", search: "?creator=alice" }, "alice")).toBe("/");
  });
  it("sends guests to Explore unless a creator is selected", () => {
    expect(collectionNavigationPath("/", { pathname: "/about", search: "" })).toBe("/explore");
    expect(collectionNavigationPath("/", { pathname: "/calendar/2026/09", search: "" })).toBe("/explore");
    expect(collectionNavigationPath("/", { pathname: "/map", search: "?creator=alice" })).toBe("/?creator=alice");
    expect(collectionNavigationPath("/", { pathname: "/setting", search: "" }, "alice")).toBe("/");
  });
  it.each(["/", "/calendar", "/map", "/attachments"])("preserves collection filters when navigating to %s", (destination) => {
    const filter = "tagSearch:work,contentSearch:a%26b,celSearch:visibility%20%3D%3D%20%22PUBLIC%22";
    const search = `?${new URLSearchParams({ creator: "alice", filter, lat: "31", lng: "121", zoom: "12", memo: "memos/a" })}`;
    const path = collectionNavigationPath(destination, { pathname: "/spaces/a/map", search }, "steven");
    const url = new URL(path, "https://memos.test");
    expect(url.pathname).toBe(destination === "/" ? "/spaces/a" : `/spaces/a${destination}`);
    expect(Object.fromEntries(url.searchParams)).toEqual({ filter, creator: "alice" });
  });
  it.each([
    ["/", "/calendar", "/calendar?filter=tagSearch%3Awork&creator=alice"],
    ["/explore", "/calendar", "/calendar?filter=tagSearch%3Awork"],
    ["/calendar", "/", "/explore?filter=tagSearch%3Awork"],
  ])("carries filters from %s to %s without changing personal or Explore scope", (pathname, destination, expected) => {
    expect(collectionNavigationPath(destination, { pathname, search: "?filter=tagSearch%3Awork" }, "alice")).toBe(expected);
  });
  it("does not carry filters from non-collection pages", () => {
    expect(collectionNavigationPath("/calendar", { pathname: "/setting", search: "?filter=tagSearch%3Awork" }, "alice")).toBe(
      "/calendar?creator=alice",
    );
  });
  it("searches from a Space's calendar and attachments into its timeline", () => {
    for (const path of ["/spaces/a/calendar/2026/09", "/spaces/a/attachments"]) {
      expect(resolveQuickFindSubmission(path, "roadmap", [], "text").destination).toBe("/spaces/a?filter=contentSearch%3Aroadmap");
    }
    expect(getRouteActionPolicy("/memos/a").searchDestination).toBe("/explore");
    expect(resolveQuickFindSubmission("/spaces/a/calendar", "roadmap", [], "text", "?creator=alice").destination).toBe(
      "/spaces/a?filter=contentSearch%3Aroadmap&creator=alice",
    );
  });
  it("carries the full calendar origin through a permanent memo link", () => {
    const parentPage = "/spaces/a/calendar/2026/09/06?filter=tagSearch%3Awork";
    expect(
      resolveMemoParentPage({ pathname: "/spaces/a/calendar/2026/09/06", search: "?filter=tagSearch%3Awork", memoName: "memos/x" }),
    ).toBe(parentPage);
    expect(resolveMemoDetailOrigin({ from: parentPage })).toBe(parentPage);
    expect(resolveMemoDetailOrigin(undefined)).toBe("/");
  });
});

describe("Space page availability", () => {
  const setup = () =>
    render(
      <MemoryRouter initialEntries={["/spaces/a"]}>
        <Routes>
          <Route element={<SpaceRoute />}>
            <Route path="/spaces/a" element={<p>space content</p>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
  it("withholds content while loading", () => {
    setup();
    expect(screen.queryByText("space content")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("space.loading");
  });
  it("renders content only after membership resolves", () => {
    state.isSpaceReady = true;
    setup();
    expect(screen.getByText("space content")).toBeInTheDocument();
  });
  it.each([Code.NotFound, Code.PermissionDenied])("shows the same unavailable state for code %s", (code) => {
    state.spaceError = new ConnectError("unavailable", code);
    setup();
    expect(screen.getByRole("status")).toHaveTextContent("space.unavailable");
    expect(screen.getByRole("link", { name: "space.back-to-memos" })).toHaveAttribute("href", "/");
    expect(screen.queryByText("space content")).toBeNull();
  });
  it("offers retry for a transient failure", () => {
    state.spaceError = new ConnectError("offline", Code.Unavailable);
    setup();
    fireEvent.click(screen.getByRole("button", { name: "search.retry" }));
    expect(state.retrySpace).toHaveBeenCalledOnce();
  });
});

describe("Space calendar navigation", () => {
  it("keeps Space and filters in month links", () => {
    render(
      <MemoryRouter initialEntries={["/spaces/a/calendar/2026/09?filter=tagSearch%3Awork"]}>
        <CalendarHeader
          stats={{
            statistics: { activityStats: {}, timeBasis: "create_time" },
            tags: {},
            hasData: false,
            loading: true,
            error: null,
            refetch: vi.fn(),
          }}
          month="2026-09"
          monthLabel="September 2026"
          today="2026-09-06"
          closable
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "common.next-month" })).toHaveAttribute(
      "href",
      "/spaces/a/calendar/2026/10?filter=tagSearch%3Awork",
    );
    expect(screen.getByRole("link", { name: "common.previous-month" })).toHaveAttribute(
      "href",
      "/spaces/a/calendar/2026/08?filter=tagSearch%3Awork",
    );
  });
  it("resolves an incomplete Space calendar address inside the Space", async () => {
    render(
      <MemoryRouter initialEntries={["/spaces/a/calendar?filter=tagSearch%3Awork"]}>
        <Routes>
          <Route path="/spaces/:spaceUid/calendar/:year?/:month?/:day?" element={<Calendar />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText("calendar content")).toBeInTheDocument();
  });
});
