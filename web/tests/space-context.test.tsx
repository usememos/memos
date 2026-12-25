import { act, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, Link, Outlet, RouterProvider, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SpaceProvider, useSpaceContext, useSpaceHomeAction } from "@/contexts/SpaceContext";
import { updateDevicePreferences } from "@/hooks/useDevicePreferences";
import { getSpaceSwitchPath } from "@/router/routes";

const state = vi.hoisted(() => ({
  user: "users/alice",
  spaces: [
    { name: "spaces/a", title: "Same" },
    { name: "spaces/b", title: "Same" },
  ],
  ready: true,
  spacesLoaded: true,
  refetchSpaces: vi.fn(async () => undefined),
}));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => ({ name: state.user, username: state.user.slice("users/".length) }) }));
vi.mock("@/hooks/useSpaceQueries", () => ({
  useSpaces: () => ({
    data: state.spacesLoaded ? state.spaces : undefined,
    isPending: !state.spacesLoaded,
    isError: false,
    refetch: state.refetchSpaces,
  }),
  useSpace: (_user: string, name?: string) => ({
    data: state.ready ? state.spaces.find((s) => s.name === name) : undefined,
    isSuccess: state.ready,
    error: null,
    refetch: vi.fn(),
  }),
}));
const Probe = () => {
  const location = useLocation();
  const context = useSpaceContext();
  const homeAction = useSpaceHomeAction("spaces/a");
  return (
    <>
      <output data-testid="path">{location.pathname + location.search}</output>
      <output data-testid="space">{context.selectedSpaceName || "all"}</output>
      <output data-testid="filter">{context.memoFilter || "all"}</output>
      <output data-testid="home-action">{homeAction ? `${homeAction.hide ? "hide" : "show"} ${homeAction.space.name}` : "none"}</output>
      <output data-testid="ready">{String(context.isSpaceReady)}</output>
      <output data-testid="duplicates">{[...context.duplicateSpaceTitles].join(",")}</output>
      <Link to={getSpaceSwitchPath(location, "spaces/b")}>B</Link>
      <Link to={getSpaceSwitchPath(location)}>Memos</Link>
      <button type="button" onClick={() => void context.refreshHiddenSpaces()}>
        Refresh
      </button>
      <Outlet />
    </>
  );
};
const setup = (path = "/") => {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: (
          <SpaceProvider>
            <Probe />
          </SpaceProvider>
        ),
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
};
describe("Spaces hidden from Home", () => {
  const hidden = '!(space in ["spaces/a"])';
  beforeEach(() => {
    localStorage.clear();
    state.ready = true;
    state.spacesLoaded = true;
    state.user = "users/alice";
    updateDevicePreferences({ spacesHiddenFromHome: ["spaces/a"] });
  });
  it.each(["/", "/calendar/2026/09?creator=alice"])("leaves them out of the viewer's own memos: %s", (path) => {
    setup(path);
    expect(screen.getByTestId("filter")).toHaveTextContent(hidden);
  });
  it.each(["/explore", "/spaces/a", "/?creator=bob"])("keeps them everywhere else: %s", (path) => {
    setup(path);
    expect(screen.getByTestId("filter")).not.toHaveTextContent("space in");
  });
  it.each([
    ["/", "hide spaces/a"],
    ["/spaces/a", "show spaces/a"],
    ["/spaces/b", "none"],
    ["/explore", "none"],
    ["/?creator=bob", "none"],
    ["/memos/123", "none"],
  ])("offers to hide a Space from Home and to show it again from inside it: %s", (path, expected) => {
    setup(path);
    expect(screen.getByTestId("home-action").textContent).toBe(expected);
  });
  it("offers nothing inside a Space that Home already shows", () => {
    updateDevicePreferences({ spacesHiddenFromHome: [] });
    setup("/spaces/a");
    expect(screen.getByTestId("home-action").textContent).toBe("none");
  });
  it("follows the choice as it changes", () => {
    setup("/");
    act(() => updateDevicePreferences({ spacesHiddenFromHome: [] }));
    expect(screen.getByTestId("filter")).not.toHaveTextContent("space in");
  });
  it("drops a Space the viewer has left, which the server would refuse", () => {
    updateDevicePreferences({ spacesHiddenFromHome: ["spaces/a", "spaces/left"] });
    setup("/");
    expect(screen.getByTestId("filter")).toHaveTextContent(hidden);
    expect(screen.getByTestId("filter")).not.toHaveTextContent("spaces/left");
  });
  it("reloads the Spaces for a retry only while some are hidden", () => {
    state.refetchSpaces.mockClear();
    setup("/");
    fireEvent.click(screen.getByText("Refresh"));
    expect(state.refetchSpaces).toHaveBeenCalledOnce();
    act(() => updateDevicePreferences({ spacesHiddenFromHome: [] }));
    fireEvent.click(screen.getByText("Refresh"));
    expect(state.refetchSpaces).toHaveBeenCalledOnce();
  });
  it("hides them before the Spaces have loaded", () => {
    state.spacesLoaded = false;
    setup("/");
    expect(screen.getByTestId("filter")).toHaveTextContent(hidden);
  });
});
describe("URL-owned Space context", () => {
  beforeEach(() => {
    localStorage.clear();
    state.ready = true;
    state.spacesLoaded = true;
    state.user = "users/alice";
  });
  it("reads All on global pages", () => {
    setup("/explore");
    expect(screen.getByTestId("space")).toHaveTextContent("all");
    expect(screen.getByTestId("filter")).toHaveTextContent("all");
  });
  it("filters Home to the signed-in creator", () => {
    setup("/");
    expect(screen.getByTestId("filter")).toHaveTextContent('creator == "users/alice"');
  });
  it.each(["/spaces/a", "/spaces/a?creator=bob"])("shows every member's memos on a Space's timeline: %s", (path) => {
    setup(path);
    expect(screen.getByTestId("filter")).toHaveTextContent('space == "spaces/a"');
    expect(screen.getByTestId("filter")).not.toHaveTextContent("creator ==");
  });
  it("has no Explore page inside a Space", () => {
    setup("/spaces/a/explore");
    expect(screen.getByTestId("space")).toHaveTextContent("all");
  });
  it("combines creator and Space filters on the other collection views", () => {
    setup("/spaces/a/calendar/2026/09?creator=bob");
    expect(screen.getByTestId("filter")).toHaveTextContent('space == "spaces/a"');
    expect(screen.getByTestId("filter")).toHaveTextContent('creator == "users/bob"');
    fireEvent.click(screen.getByText("B"));
    expect(screen.getByTestId("path")).toHaveTextContent("/spaces/b/calendar/2026/09?creator=bob");
  });
  it("returns from a Space's timeline to the personal Home", () => {
    setup("/spaces/a?filter=tagSearch%3Awork");
    fireEvent.click(screen.getByText("Memos"));
    expect(screen.getByTestId("path").textContent).toBe("/?filter=tagSearch%3Awork");
  });
  it("restores Space from a deep link before metadata has loaded", () => {
    state.ready = false;
    setup("/spaces/a/calendar/2026/09/06");
    expect(screen.getByTestId("space")).toHaveTextContent("spaces/a");
    expect(screen.getByTestId("filter")).toHaveTextContent('space == "spaces/a"');
    expect(screen.getByTestId("ready")).toHaveTextContent("false");
  });
  it("preserves dates and filters through A, B, All and browser history", async () => {
    const suffix = "/calendar/2026/09/06?filter=tagSearch%3Awork";
    const router = setup(`/spaces/a${suffix}`);
    fireEvent.click(screen.getByText("B"));
    expect(screen.getByTestId("path").textContent).toBe(`/spaces/b${suffix}`);
    expect(screen.getByTestId("space")).toHaveTextContent("spaces/b");
    expect(screen.getByTestId("duplicates")).toHaveTextContent("Same");
    fireEvent.click(screen.getByText("Memos"));
    expect(screen.getByTestId("path").textContent).toBe(suffix);
    await act(() => router.navigate(-1));
    expect(screen.getByTestId("space")).toHaveTextContent("spaces/b");
    await act(() => router.navigate(-1));
    expect(screen.getByTestId("space")).toHaveTextContent("spaces/a");
    await act(() => router.navigate(1));
    expect(screen.getByTestId("space")).toHaveTextContent("spaces/b");
  });
  it.each(["/memos/123", "/archived", "/inbox", "/setting", "/u/alice"])("keeps %s global and switches to the Space's timeline", (path) => {
    setup(`${path}?filter=tagSearch%3Awork`);
    expect(screen.getByTestId("space")).toHaveTextContent("all");
    fireEvent.click(screen.getByText("B"));
    expect(screen.getByTestId("path").textContent).toBe("/spaces/b");
  });
});
