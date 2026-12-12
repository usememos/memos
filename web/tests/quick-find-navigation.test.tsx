import { act, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import QuickFindDialog from "@/components/AppSidebar/QuickFindDialog";
import MemoFilters from "@/components/MemoFilters";
import { AppSidebarProvider, useAppSidebar } from "@/contexts/AppSidebarContext";
import { SpaceProvider, useSpaceContext } from "@/contexts/SpaceContext";

const state = vi.hoisted(() => ({
  currentUser: { name: "users/alice" } as { name: string } | undefined,
  spaces: [{ name: "spaces/product", title: "Product", description: "" }],
  semanticSearch: false,
  filters: [] as Array<{ factor: "contentSearch" | "celSearch" | "tagSearch"; value: string }>,
  setFilters: vi.fn(),
  setMemoView: vi.fn(),
  removeFilter: vi.fn(),
}));

vi.mock("@/contexts/MemoFilterContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/contexts/MemoFilterContext")>();
  return {
    ...actual,
    useMemoFilterContext: () => ({
      filters: state.filters,
      memoView: undefined,
      setFilters: state.setFilters,
      setMemoView: state.setMemoView,
      removeFilter: state.removeFilter,
    }),
  };
});

vi.mock("@/contexts/InstanceContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/contexts/InstanceContext")>()),
  useInstance: () => ({ profile: { aiFeatures: { semanticSearch: state.semanticSearch } } }),
}));

vi.mock("@/hooks/useCurrentUser", () => ({
  default: () => state.currentUser,
}));

vi.mock("@/hooks/useSpaceQueries", () => ({
  useSpaces: () => ({ data: state.spaces, isSuccess: true, isPending: false, isError: false }),
  useSpace: (_user: string, name: string) => ({
    data: state.spaces.find((space) => space.name === name),
    isSuccess: true,
    error: null,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/hooks/useUserQueries", () => ({
  useMemoViews: () => ({ data: [] }),
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string, params?: { scope?: string }) => (params?.scope ? `${key} ${params.scope}` : key),
}));

const Harness = () => {
  const location = useLocation();
  const { setQuickFindOpen } = useAppSidebar();
  const { collectionScope } = useSpaceContext();

  return (
    <>
      <output data-testid="path">{`${location.pathname}${location.search}`}</output>
      <output data-testid="scope">{collectionScope.kind === "space" ? collectionScope.name : collectionScope.kind}</output>
      <button type="button" onClick={() => setQuickFindOpen(true)}>
        Open Quick Find
      </button>
      <QuickFindDialog />
      <MemoFilters />
    </>
  );
};

describe("Quick Find navigation", () => {
  beforeEach(() => {
    sessionStorage.clear();
    state.currentUser = { name: "users/alice" };
    state.spaces = [{ name: "spaces/product", title: "Product", description: "" }];
    state.semanticSearch = false;
    state.filters = [];
    state.setFilters.mockClear();
    state.setMemoView.mockClear();
  });

  const renderSearch = (initialEntry = "/explore") => {
    const router = createMemoryRouter(
      [
        {
          path: "*",
          element: (
            <SpaceProvider>
              <AppSidebarProvider>
                <Harness />
              </AppSidebarProvider>
            </SpaceProvider>
          ),
        },
      ],
      { initialEntries: [initialEntry] },
    );
    render(<RouterProvider router={router} />);
    return router;
  };
  const openQuickFind = () => fireEvent.click(screen.getByRole("button", { name: "Open Quick Find" }));

  it("submits a text query from the input's search action", async () => {
    renderSearch();
    openQuickFind();
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "roadmap" } });
    fireEvent.click(screen.getByRole("button", { name: "common.search" }));

    expect(state.setFilters).toHaveBeenCalledWith([{ factor: "contentSearch", value: "roadmap" }]);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("searches across all readable memos by default from Home and honors unchecking Search all", async () => {
    const router = renderSearch("/");
    openQuickFind();

    const searchAll = await screen.findByRole("checkbox", { name: "search.search-scope common.all" });
    expect(searchAll).toBeChecked();

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "roadmap" } });
    fireEvent.click(screen.getByRole("button", { name: "common.search" }));
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/explore?filter=contentSearch%3Aroadmap"));
    expect(state.setFilters).not.toHaveBeenCalled();

    // Navigate back to Home, reopen dialog (resets to checked), uncheck, and verify scoped Home search.
    await act(async () => {
      await router.navigate("/");
    });
    openQuickFind();
    const reopenedToggle = await screen.findByRole("checkbox", { name: "search.search-scope common.all" });
    expect(reopenedToggle).toBeChecked();
    fireEvent.click(reopenedToggle);
    expect(reopenedToggle).not.toBeChecked();

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "roadmap" } });
    fireEvent.click(screen.getByRole("button", { name: "common.search" }));
    expect(state.setFilters).toHaveBeenCalledWith([{ factor: "contentSearch", value: "roadmap" }]);
    expect(screen.getByTestId("path")).toHaveTextContent("/");
  });

  it.each([
    ["unscoped Explore", "/explore"],
    ["global routes", "/inbox"],
  ])("omits the Search all toggle on %s", async (_label, path) => {
    renderSearch(path);
    openQuickFind();
    await screen.findByRole("textbox");
    expect(screen.queryByRole("checkbox", { name: "search.search-scope common.all" })).not.toBeInTheDocument();
  });

  it("omits the Search all toggle for guests", async () => {
    state.currentUser = undefined;
    renderSearch("/");
    openQuickFind();
    await screen.findByRole("textbox");
    expect(screen.queryByRole("checkbox", { name: "search.search-scope common.all" })).not.toBeInTheDocument();
  });

  it("preserves the draft when changing modes and submits CEL with Enter", async () => {
    renderSearch();
    openQuickFind();
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "pinned || has_link" } });
    fireEvent.click(screen.getByRole("button", { name: "search.expression-mode" }));
    const expression = screen.getByRole("textbox");
    expect(expression.tagName).toBe("TEXTAREA");
    expect(expression).toHaveValue("pinned || has_link");
    expect(expression).toHaveFocus();
    fireEvent.keyDown(expression, { key: "Enter", shiftKey: true });
    expect(state.setFilters).not.toHaveBeenCalled();
    fireEvent.keyDown(expression, { key: "Enter" });
    expect(state.setFilters).toHaveBeenCalledWith([{ factor: "celSearch", value: "pinned || has_link" }]);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("moves keyboard focus across the mode switch without losing the draft", async () => {
    renderSearch();
    openQuickFind();
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "pinned" } });
    const textMode = screen.getByRole("button", { name: "search.text" });
    act(() => textMode.focus());
    fireEvent.keyDown(textMode, { key: "ArrowRight" });
    const expressionMode = screen.getByRole("button", { name: "search.expression-mode" });
    await waitFor(() => expect(expressionMode).toHaveFocus());
    // Arrow keys move focus; pressing a mode chooses it.
    expect(textMode).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(expressionMode);
    expect(expressionMode).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("textbox")).toHaveValue("pinned");
  });

  it("restores the expression from its chip and discards cancelled changes", async () => {
    state.filters = [
      { factor: "celSearch", value: "pinned\n || has_code" },
      { factor: "tagSearch", value: "work" },
    ];
    renderSearch();
    openQuickFind();
    const expression = await screen.findByRole("textbox");
    expect(expression).toHaveValue("pinned\n || has_code");
    expect(screen.getByRole("button", { name: "search.expression-mode" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(expression, { target: { value: "has_link" } });
    fireEvent.keyDown(expression, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(state.setFilters).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "search.edit-query" }));
    expect(await screen.findByRole("textbox")).toHaveValue("pinned\n || has_code");
    fireEvent.click(screen.getByRole("button", { name: "search.text" }));
    expect(screen.getByRole("textbox")).toHaveValue("pinned || has_code");
    fireEvent.click(screen.getByRole("button", { name: "search.expression-mode" }));
    expect(screen.getByRole("textbox")).toHaveValue("pinned\n || has_code");
  });

  it.each(["text", "cel"])("ignores Enter during IME composition in %s mode", async (mode) => {
    renderSearch();
    openQuickFind();
    if (mode === "cel") fireEvent.click(screen.getByRole("button", { name: "search.expression-mode" }));
    const input = await screen.findByRole("textbox");
    fireEvent.change(input, { target: { value: "pinned" } });
    const composingEnter = createEvent.keyDown(input, { key: "Enter", isComposing: true });
    const legacyComposingEnter = createEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    fireEvent(input, composingEnter);
    fireEvent(input, legacyComposingEnter);
    expect(composingEnter.defaultPrevented).toBe(false);
    expect(legacyComposingEnter.defaultPrevented).toBe(false);
    expect(state.setFilters).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])("leaves IME candidate arrows alone with %j", async (composition) => {
    state.semanticSearch = true;
    renderSearch();
    openQuickFind();
    const input = await screen.findByRole("combobox");
    fireEvent.change(input, { target: { value: "日本" } });

    expect(fireEvent.keyDown(input, { key: "ArrowDown", ...composition })).toBe(true);
    expect(screen.getByRole("option")).toHaveAttribute("aria-selected", "false");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option")).toHaveAttribute("aria-selected", "true");
    expect(fireEvent.keyDown(input, { key: "ArrowUp", ...composition })).toBe(true);
    expect(screen.getByRole("option")).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(state.setFilters).toHaveBeenCalledWith([{ factor: "aboutSearch", value: "日本" }]);
  });

  it("removes only CEL using the chip remove button", async () => {
    state.filters = [
      { factor: "celSearch", value: "pinned" },
      { factor: "tagSearch", value: "work" },
    ];
    renderSearch();
    openQuickFind();
    fireEvent.keyDown(await screen.findByRole("textbox"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const [removeCel] = screen.getAllByRole("button", { name: "memo.filters.remove" });
    fireEvent.click(removeCel);
    const predicate = state.removeFilter.mock.calls[0][0];
    expect(state.filters.filter((filter) => !predicate(filter))).toEqual([{ factor: "tagSearch", value: "work" }]);
  });

  it("searches from Inbox into global Explore in one history step", async () => {
    const router = renderSearch("/inbox");

    expect(screen.getByTestId("scope")).toHaveTextContent("all");
    openQuickFind();
    const input = await screen.findByRole("textbox");
    fireEvent.change(input, { target: { value: "roadmap" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/explore?filter=contentSearch%3Aroadmap"));
    expect(state.setFilters).not.toHaveBeenCalled();
    expect(screen.getByTestId("scope")).toHaveTextContent("all");

    await act(async () => {
      await router.navigate(-1);
    });

    expect(screen.getByTestId("path")).toHaveTextContent("/inbox");
  });

  it("keeps a unique selected Space title compact in route-collection search", async () => {
    renderSearch("/spaces/product");

    openQuickFind();
    const input = await screen.findByRole("textbox");
    expect(input).toHaveAttribute("placeholder", "search.search-scope common.all");
    fireEvent.click(screen.getByRole("checkbox", { name: "search.search-scope common.all" }));
    expect(input).toHaveAttribute("placeholder", "search.search-scope Product · common.memos");
    expect(input).toHaveAttribute("aria-label", "search.search-scope Product · common.memos");
  });

  it("shows a UID for matching titles and compacts its UUID only in the placeholder", async () => {
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    state.spaces = [
      { name: `spaces/${uuid}`, title: "Product", description: "" },
      { name: "spaces/product-roadmap", title: "Product", description: "" },
    ];
    renderSearch(`/spaces/${uuid}`);

    openQuickFind();
    const input = await screen.findByRole("textbox");
    expect(input).toHaveAttribute("placeholder", "search.search-scope common.all");
    fireEvent.click(screen.getByRole("checkbox", { name: "search.search-scope common.all" }));
    expect(input).toHaveAttribute("placeholder", "search.search-scope Product (123e4567…) · common.memos");
    expect(input).toHaveAttribute("aria-label", `search.search-scope Product (${uuid}) · common.memos`);
  });

  it("preserves an anonymous global page in history", async () => {
    state.currentUser = undefined;

    const router = renderSearch("/about");

    openQuickFind();
    const input = await screen.findByRole("textbox");
    fireEvent.change(input, { target: { value: "roadmap" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/explore?filter=contentSearch%3Aroadmap"));

    await act(async () => {
      await router.navigate(-1);
    });

    expect(screen.getByTestId("path")).toHaveTextContent("/about");
  });
});
