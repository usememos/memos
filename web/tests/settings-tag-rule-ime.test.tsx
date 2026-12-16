import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import TagsSection from "@/components/Settings/TagsSection";

const { save, getUserStats } = vi.hoisted(() => ({ save: vi.fn(), getUserStats: vi.fn() }));
vi.mock("@/connect", () => ({ userServiceClient: { getUserStats } }));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ currentUser: { name: "users/test" } }) }));
const settings = { tags: {} };
vi.mock("@/hooks/useTagSettings", () => ({
  useTagSettings: () => ({ userName: "users/test", userTagsSetting: settings, save, saving: false }),
}));

beforeEach(() => {
  settings.tags = {};
  save.mockReset().mockResolvedValue(true);
  getUserStats.mockReset().mockResolvedValue({ tagCounts: {} });
});

function renderTags() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TagsSection />
    </QueryClientProvider>,
  );
}

async function openPicker(list = "blurred-memos") {
  fireEvent.click(screen.getByRole("button", { name: `setting.tags.add-tag · setting.tags.${list}` }));
  return screen.findByRole("combobox");
}

it("explains only the preferences that have no saved tags", () => {
  settings.tags = { daily: { blurContent: true } };
  renderTags();
  expect(screen.queryByText("setting.tags.blur-empty")).toBeNull();
  expect(screen.getByText("setting.tags.colors-empty")).toBeVisible();
});

it("does not submit during IME composition and keeps punctuation literal", async () => {
  renderTags();
  const input = await openPicker();
  fireEvent.change(input, { target: { value: "회의" } });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "회의/C++" } });
  fireEvent.submit(input.closest("form")!);
  expect(save).toHaveBeenCalledExactlyOnceWith({ "회의/C\\+\\+(/.*)?": expect.objectContaining({ blurContent: true }) });
});

it("lists only saved preferences, with no counts or extra requests for pattern matches", async () => {
  settings.tags = { work: { blurContent: true }, "a/.*": { blurContent: true }, daily: { backgroundColor: { red: 1 } } };
  getUserStats.mockResolvedValue({ tagCounts: { "a/x": 1, "a/y": 1, "work/client": 1, work: 2, journal: 1 } });
  renderTags();
  const blur = within(screen.getByRole("list", { name: "setting.tags.blurred-memos" }));
  expect(await blur.findByText("setting.tags.includes-children")).toBeVisible();
  expect(blur.getAllByRole("listitem")).toHaveLength(2);
  expect(blur.getByText("a/.*")).toBeVisible();
  expect(screen.queryByText("#journal")).toBeNull();
  const input = await openPicker();
  fireEvent.change(input, { target: { value: "work/client" } });
  expect(await screen.findByText("setting.tags.inherited")).toBeVisible();
  expect(screen.getByRole("button", { name: "setting.tags.add-tag" })).toBeDisabled();
  expect(screen.queryByText("setting.tags.used-count")).toBeNull();
  expect(getUserStats).toHaveBeenCalledTimes(1);
});

it("adds blur to a colored tag without replacing its color or other entries", async () => {
  settings.tags = { work: { blurContent: true }, daily: { backgroundColor: { red: 1 } } };
  renderTags();
  const input = await openPicker();
  fireEvent.change(input, { target: { value: "#daily" } });
  fireEvent.submit(input.closest("form")!);
  expect(save).toHaveBeenCalledExactlyOnceWith({
    work: { blurContent: true },
    daily: expect.objectContaining({ blurContent: true, backgroundColor: expect.objectContaining({ red: 1 }) }),
  });
});

it("keeps literal tag names after a failed save without changing existing patterns", async () => {
  settings.tags = { "work/.*": { blurContent: true } };
  renderTags();
  const input = await openPicker();
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.change(input, { target: { value: "notes/.*" } });
  save.mockResolvedValueOnce(false);
  fireEvent.submit(input.closest("form")!);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(input).toHaveValue("notes/.*");
  fireEvent.submit(input.closest("form")!);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(save).toHaveBeenLastCalledWith({
    "work/.*": { blurContent: true },
    "notes/\\.\\*(/.*)?": expect.objectContaining({ blurContent: true }),
  });
});

it("adds a color to a literal tag even when a matching pattern is saved", async () => {
  settings.tags = { "a.b": { blurContent: true } };
  renderTags();
  const input = await openPicker("tag-colors");
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.change(input, { target: { value: "a.b" } });
  fireEvent.click(screen.getByRole("button", { name: "editor.drawing.color-blue" }));
  fireEvent.submit(input.closest("form")!);
  expect(save).toHaveBeenCalledExactlyOnceWith({
    "a.b": { blurContent: true },
    "a\\.b(/.*)?": expect.objectContaining({ backgroundColor: expect.anything() }),
  });
});

it("clears a color without removing the tag's blur rule", async () => {
  settings.tags = { daily: { blurContent: true, backgroundColor: { blue: 1 } } };
  renderTags();
  fireEvent.click(screen.getByRole("button", { name: "setting.tags.background-color #daily" }));
  fireEvent.click(await screen.findByRole("button", { name: "setting.tags.default-color" }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "common.save" }));
  await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({ daily: expect.objectContaining({ blurContent: true }) }));
  expect(save.mock.calls[0][0].daily.backgroundColor).toBeUndefined();
});
