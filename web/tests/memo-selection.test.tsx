import { create } from "@bufbuild/protobuf";
import { BinaryWriter } from "@bufbuild/protobuf/wire";
import { Code, ConnectError } from "@connectrpc/connect";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useContext } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { MemoSelectionProvider } from "@/components/PagedMemoList/MemoSelection";
import { SelectedMemoNamesContext, useMemoSelection } from "@/components/PagedMemoList/MemoSelectionContext";
import { memoKeys } from "@/hooks/useMemoQueries";
import { type OutboxItem, setOutboxUser } from "@/lib/offline/outbox";
import { shouldRetry } from "@/lib/query-client";
import { showErrorToast } from "@/lib/toast";
import { State } from "@/types/proto/api/common_pb";
import { MemoSchema, Visibility } from "@/types/proto/api/memo_service_pb";

const api = vi.hoisted(() => ({ getMemo: vi.fn(), updateMemo: vi.fn(), deleteMemo: vi.fn() }));
const toast = vi.hoisted(() => ({ add: vi.fn(), close: vi.fn() }));
vi.mock("@/hooks/useSpaceQueries", () => ({
  useSpaces: () => ({
    data: [
      { name: "spaces/design", title: "Design" },
      { name: "spaces/research", title: "Research" },
    ],
  }),
}));
vi.mock("@/hooks/useUserQueries", async (original) => ({
  ...(await original<typeof import("@/hooks/useUserQueries")>()),
  useTagCounts: () => ({ data: { work: 2, home: 1 } }),
}));
vi.mock("@/connect", () => ({ memoServiceClient: api }));
vi.mock("@/lib/toast", () => ({ toast, showErrorToast: vi.fn() }));
vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string, options?: { count?: number; space?: string }) =>
    options ? `${key} ${options.space ?? options.count}` : key,
}));

const owner = "users/alex";
const memo = (id: number, creator = owner, parent = "") =>
  create(MemoSchema, { name: `memos/${id}`, creator, parent, state: State.NORMAL });
const memos = [memo(1), memo(2), memo(3, "users/other"), memo(4, owner, "memos/1"), memo(5)];

function Cards() {
  const selection = useMemoSelection();
  const selected = useContext(SelectedMemoNamesContext);
  return [...(selection?.eligible.keys() ?? [])].map((name) => (
    <button key={name} type="button" aria-pressed={selected?.has(name)} onClick={() => selection?.toggle(name)}>
      {name}
    </button>
  ));
}

const list = (client: QueryClient, scope = "home", loaded = memos, archived = false) => (
  <QueryClientProvider client={client}>
    <MemoSelectionProvider memos={loaded} outbox={[{ memo: memos[4] } as OutboxItem]} owner={owner} archived={archived} scope={scope}>
      <Cards />
    </MemoSelectionProvider>
  </QueryClientProvider>
);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.resetAllMocks();
  setOutboxUser(owner);
});

it("selects only loaded, saved root memos by the current user and resets on filter changes", async () => {
  const client = new QueryClient();
  const { rerender } = render(list(client));
  click("memos/1");
  click("memo.batch.selected 1");
  fireEvent.click(await screen.findByRole("menuitem", { name: "memo.batch.select-loaded (2)" }));
  rerender(list(client, "home", [...memos, memo(6)]));
  expect(screen.getByRole("button", { name: "memos/6" })).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByText("memo.batch.selected 2")).toBeInTheDocument();
  rerender(list(client, "tag"));
  expect(screen.queryByText(/memo.batch.selected/)).toBeNull();
});

it("leaves selection on Escape after the open menu has closed", async () => {
  render(list(new QueryClient()));
  click("memos/1");
  click("memo.batch.selected 1");
  fireEvent.keyDown(await screen.findByRole("menu"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  const button = screen.getByRole("button", { name: "memos/1" });
  expect(button).toHaveAttribute("aria-pressed", "true");
  fireEvent.keyDown(button, { key: "Escape" });
  expect(screen.queryByText(/memo.batch.selected/)).toBeNull();
});

it("keeps failures selected and undoes only the successful archive", async () => {
  const client = new QueryClient();
  client.setQueryData(memoKeys.list({}), { memos });
  api.updateMemo
    .mockResolvedValueOnce({ ...memos[0], state: State.ARCHIVED })
    .mockRejectedValueOnce(new Error("refused"))
    .mockResolvedValueOnce(memos[0]);
  render(list(client));
  click("memos/1");
  click("memos/2");
  click("common.archive");
  await waitFor(() => expect(toast.add).toHaveBeenCalledOnce());
  expect(screen.getByRole("button", { name: "memos/2" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "memos/1" })).toHaveAttribute("aria-pressed", "false");
  expect(client.getQueryData(memoKeys.detail("memos/2"))).toMatchObject({ state: State.NORMAL });
  const result = toast.add.mock.calls[0][0];
  expect(result.title).toContain("memo.batch.failed 1");
  await result.actionProps.onClick();
  expect(api.updateMemo).toHaveBeenCalledTimes(3);
  expect(api.updateMemo.mock.calls[2][0].memo).toMatchObject({ name: "memos/1", state: State.NORMAL });
});

it("confirms and deletes each memo once across overlapping pages and does not offer undo", async () => {
  const client = new QueryClient();
  render(list(client, "home", [memo(1), memo(2), memo(2)]));
  click("memos/1");
  click("memos/2");
  expect(screen.getByText("memo.batch.selected 2")).toBeVisible();
  click("common.delete");
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent("memo.batch.delete 2");
  expect(api.deleteMemo).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "common.delete" }));
  await waitFor(() => expect(toast.add).toHaveBeenCalledOnce());
  expect(api.deleteMemo.mock.calls).toEqual([[{ name: "memos/1" }], [{ name: "memos/2" }]]);
  expect(toast.add.mock.calls[0][0].actionProps).toBeUndefined();
  expect(screen.queryByText(/memo.batch.selected/)).toBeNull();
});

const mixed = [
  { ...memo(1), visibility: Visibility.PRIVATE },
  { ...memo(2), visibility: Visibility.SPACE, space: "spaces/research" },
];

async function editSelection(action: "move" | "visibility" | "edit-tags", loaded = mixed) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: shouldRetry, retryDelay: 0 } } });
  render(list(client, "home", loaded));
  click("memos/1");
  click("memos/2");
  click("common.more");
  fireEvent.click(await screen.findByRole("menuitem", { name: `memo.batch.${action}` }));
  const dialog = within(await screen.findByRole("dialog"));
  return { client, dialog };
}

async function chooseOption(field: string, name: string) {
  fireEvent.click(screen.getByRole("combobox", { name: field }));
  const option = await screen.findByRole("option", { name });
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
}

it("only changes visibility where needed, with no Space audience across placements", async () => {
  const { dialog } = await editSelection("visibility");
  expect(dialog.getAllByRole("radio")).toHaveLength(3);
  expect(dialog.queryByRole("combobox")).toBeNull();
  fireEvent.click(dialog.getByRole("radio", { name: "memo.audience.private" }));
  expect(dialog.getByText("memo.batch.links")).toBeVisible();
  expect(api.updateMemo).not.toHaveBeenCalled();
  api.updateMemo.mockResolvedValue({ ...mixed[1], visibility: Visibility.PRIVATE });
  click("common.update (1)");
  await waitFor(() => expect(toast.add).toHaveBeenCalledOnce());
  expect(api.updateMemo.mock.calls).toHaveLength(1);
  expect(api.updateMemo.mock.calls[0][0]).toMatchObject({
    memo: { name: "memos/2", visibility: Visibility.PRIVATE },
    updateMask: { paths: ["visibility"] },
  });
  expect(toast.add.mock.calls[0][0].actionProps).toBeUndefined();
});

it("binds a members-only change to the common Space shown when confirming", async () => {
  const { dialog } = await editSelection("visibility", [{ ...mixed[0], space: "spaces/research" }, mixed[1]]);
  fireEvent.click(dialog.getByRole("radio", { name: "memo.visibility.space-description Research" }));
  api.updateMemo.mockResolvedValue({ ...mixed[1], name: mixed[0].name });
  click("common.update (1)");
  await waitFor(() => expect(toast.add).toHaveBeenCalledOnce());
  expect(api.updateMemo.mock.calls[0][0]).toMatchObject({
    memo: { name: "memos/1", space: "spaces/research", visibility: Visibility.SPACE },
    updateMask: { paths: ["space", "visibility"] },
  });
});

it("shows the shared audience once and only opens other choices on request", async () => {
  const { dialog } = await editSelection("move", [mixed[0], { ...mixed[1], visibility: Visibility.PRIVATE }]);
  expect(dialog.getByRole("button", { name: "memo.batch.move-confirm (2)" })).toBeDisabled();
  await chooseOption("space.current", "Design");
  expect(dialog.getByRole("combobox", { name: "common.visibility" })).toHaveTextContent("memo.audience.private");
  expect(dialog.queryByText("memo.batch.keep")).toBeNull();
  expect(dialog.queryByRole("radio")).toBeNull();
  await chooseOption("common.visibility", "memo.visibility.space-description Design");
  api.updateMemo.mockImplementation(async ({ memo }) => ({ ...memo, creator: owner }));
  click("memo.batch.move-confirm (2)");
  await waitFor(() => expect(api.updateMemo).toHaveBeenCalledTimes(2));
  for (const [request] of api.updateMemo.mock.calls) {
    expect(request).toMatchObject({
      memo: { space: "spaces/design", visibility: Visibility.SPACE },
      updateMask: { paths: ["space", "visibility"] },
    });
  }
});

it.each([
  { conflicts: 1, message: "message.update-succeed · memo.batch.failed 1 · memo.batch.revoke" },
  { conflicts: 2, message: "memo.batch.failed 2 · memo.batch.revoke" },
])("reports $conflicts share conflicts without retrying and keeps only failed memos selected", async ({ conflicts, message }) => {
  const loaded = mixed.map((memo) => ({ ...memo, space: "spaces/research", visibility: Visibility.PRIVATE }));
  const { dialog } = await editSelection("visibility", loaded);
  fireEvent.click(dialog.getByRole("radio", { name: "memo.visibility.space-description Research" }));
  const conflict = new ConnectError("active share", Code.FailedPrecondition);
  conflict.details.push({ type: "google.rpc.ErrorInfo", value: new BinaryWriter().tag(1, 2).string("MEMO_SHARE_CONFLICT").finish() });
  for (let i = 0; i < conflicts; i++) api.updateMemo.mockRejectedValueOnce(conflict);
  api.updateMemo.mockResolvedValue(mixed[1]);
  click("common.update (2)");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.updateMemo.mock.calls.map(([request]) => request.memo.name)).toEqual(["memos/1", "memos/2"]);
  expect(showErrorToast).toHaveBeenCalledWith(message);
  expect(screen.getByRole("button", { name: "memos/1" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "memos/2" })).toHaveAttribute("aria-pressed", String(conflicts === 2));
});

it("still retries a temporary failure when changing visibility", async () => {
  const { dialog } = await editSelection("visibility");
  fireEvent.click(dialog.getByRole("radio", { name: "memo.audience.private" }));
  api.updateMemo
    .mockRejectedValueOnce(new ConnectError("offline", Code.Unavailable))
    .mockResolvedValue({ ...mixed[1], visibility: Visibility.PRIVATE });
  click("common.update (1)");
  await waitFor(() => expect(toast.add).toHaveBeenCalledOnce());
  expect(api.updateMemo).toHaveBeenCalledTimes(2);
  expect(showErrorToast).not.toHaveBeenCalled();
});

it("keeps individual audiences on move, confirms changed members and refreshes only once", async () => {
  const { client, dialog } = await editSelection("move");
  await chooseOption("space.current", "Design");
  expect(dialog.getByText(/memo.audience.private \(1\).*Design \(1\)/)).toBeVisible();
  const refresh = vi.spyOn(client, "invalidateQueries");
  api.updateMemo
    .mockResolvedValueOnce({ ...mixed[0], space: "spaces/design" })
    .mockRejectedValueOnce(new ConnectError("refused", Code.PermissionDenied));
  click("memo.batch.move-confirm (2)");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.updateMemo.mock.calls.map(([request]) => request)).toMatchObject([
    { memo: { name: "memos/1", space: "spaces/design" }, updateMask: { paths: ["space"] } },
    { memo: { name: "memos/2", space: "spaces/design", visibility: Visibility.SPACE }, updateMask: { paths: ["space", "visibility"] } },
  ]);
  expect(refresh.mock.calls.filter(([filters]) => filters?.queryKey === memoKeys.all)).toHaveLength(1);
  expect(showErrorToast).toHaveBeenCalledWith("message.update-succeed · memo.batch.failed 1");
  expect(screen.getByRole("button", { name: "memos/2" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "memos/1" })).toHaveAttribute("aria-pressed", "false");
});

it("removes a members-only placement as private and clears the prior destination's audience", async () => {
  const { dialog } = await editSelection("move");
  await chooseOption("space.current", "Design");
  await chooseOption("common.visibility", "memo.visibility.space-description Design");
  expect(dialog.getByText("memo.batch.revoke")).toBeVisible();
  await chooseOption("space.current", "memo.batch.remove");
  expect(dialog.getByText("memo.audience.space → memo.audience.private")).toBeVisible();
  expect(dialog.getByRole("combobox", { name: "common.visibility" })).toHaveTextContent("memo.audience.private");
  api.updateMemo.mockResolvedValue({ ...mixed[1], space: "", visibility: Visibility.PRIVATE });
  click("memo.batch.remove (1)");
  await waitFor(() => expect(api.updateMemo).toHaveBeenCalledOnce());
  expect(api.updateMemo.mock.calls[0][0]).toMatchObject({
    memo: { name: "memos/2", space: "", visibility: Visibility.PRIVATE },
    updateMask: { paths: ["space", "visibility"] },
  });
});

const tagged = [
  { ...memo(1), content: "Plan #work/project", tags: ["work", "work/project"] },
  { ...memo(2), content: "Call #work `#work`", tags: ["work"] },
];

/** A server that holds `contents`, which other devices may change. */
function serveContents(contents: Record<string, string>) {
  api.getMemo.mockImplementation(async ({ name }) => create(MemoSchema, { name, creator: owner, content: contents[name] }));
  api.updateMemo.mockImplementation(async ({ memo }) => {
    contents[memo.name] = memo.content;
    return memo;
  });
  return contents;
}

it("replaces a tag and the ones under it in the latest text, and undoes only what is still as it left it", async () => {
  const { dialog } = await editSelection("edit-tags", tagged);
  const server = serveContents({ "memos/1": "Newer plan #work/project", "memos/2": "Call #work `#work`" });
  expect(dialog.getByRole("button", { name: "memo.batch.replace-tag" })).toBeDisabled();
  await chooseOption("common.tags", "#work (2)");
  expect(dialog.getByText("setting.tags.includes-children")).toBeVisible();
  const input = dialog.getByRole("combobox", { name: "memo.batch.new-tag" });
  fireEvent.change(input, { target: { value: "not a tag" } });
  expect(dialog.getByRole("alert")).toHaveTextContent("memo.batch.invalid-tag");
  expect(dialog.getByRole("button", { name: "memo.batch.replace-tag (2)" })).toBeDisabled();
  fireEvent.change(input, { target: { value: "#job" } });
  click("memo.batch.replace-tag (2)");
  await waitFor(() => expect(toast.add).toHaveBeenCalledOnce());
  expect(server).toEqual({ "memos/1": "Newer plan #job/project", "memos/2": "Call #job `#work`" });
  expect(api.updateMemo.mock.calls[0][0].updateMask.paths).toEqual(["content"]);

  server["memos/2"] = "Changed elsewhere #job";
  await toast.add.mock.calls[0][0].actionProps.onClick();
  expect(server).toEqual({ "memos/1": "Newer plan #work/project", "memos/2": "Changed elsewhere #job" });
  expect(showErrorToast).toHaveBeenCalledWith("memo.batch.failed 1");
});

it("removes a tag only from the memos that have it", async () => {
  const { dialog } = await editSelection("edit-tags", tagged);
  const server = serveContents({ "memos/1": "Plan #work/project", "memos/2": "Call #work `#work`" });
  await chooseOption("common.tags", "#work/project (1)");
  fireEvent.click(dialog.getByRole("radio", { name: "memo.batch.remove-tag" }));
  expect(dialog.queryByRole("combobox", { name: "memo.batch.new-tag" })).toBeNull();
  click("memo.batch.remove-tag (1)");
  await waitFor(() => expect(toast.add).toHaveBeenCalledOnce());
  expect(server).toEqual({ "memos/1": "Plan", "memos/2": "Call #work `#work`" });
  expect(api.getMemo).toHaveBeenCalledOnce();
});

it("keeps a memo that would be left empty, and leaves it selected", async () => {
  const { dialog } = await editSelection("edit-tags", tagged);
  const server = serveContents({ "memos/1": "#work", "memos/2": "Call #work" });
  await chooseOption("common.tags", "#work (2)");
  fireEvent.click(dialog.getByRole("radio", { name: "memo.batch.remove-tag" }));
  click("memo.batch.remove-tag (2)");
  await waitFor(() => expect(toast.add).toHaveBeenCalledOnce());
  expect(server).toEqual({ "memos/1": "#work", "memos/2": "Call" });
  expect(toast.add.mock.calls[0][0].title).toContain("memo.batch.failed 1");
  expect(screen.getByRole("button", { name: "memos/1" })).toHaveAttribute("aria-pressed", "true");
});

it.each(["", "[^note#work]"])("does not offer tag editing when no tag can be edited in %j", async (content) => {
  render(list(new QueryClient(), "home", [{ ...memo(1), content, tags: content ? ["work"] : [] }]));
  click("memos/1");
  click("common.more");
  await screen.findByRole("menuitem", { name: "memo.batch.visibility" });
  expect(screen.queryByRole("menuitem", { name: "memo.batch.edit-tags" })).toBeNull();
});

it("keeps the archived bar limited to restore and delete", () => {
  render(list(new QueryClient(), "archived", memos, true));
  click("memos/1");
  expect(screen.queryByRole("button", { name: "common.more" })).toBeNull();
  expect(screen.getByRole("button", { name: "common.restore" })).toBeEnabled();
});
