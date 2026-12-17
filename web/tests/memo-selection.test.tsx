import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useContext } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { MemoSelectionProvider } from "@/components/PagedMemoList/MemoSelection";
import { SelectedMemoNamesContext, useMemoSelection } from "@/components/PagedMemoList/MemoSelectionContext";
import { memoKeys } from "@/hooks/useMemoQueries";
import { type OutboxItem, setOutboxUser } from "@/lib/offline/outbox";
import { State } from "@/types/proto/api/common_pb";
import { MemoSchema } from "@/types/proto/api/memo_service_pb";

const api = vi.hoisted(() => ({ updateMemo: vi.fn(), deleteMemo: vi.fn() }));
const toast = vi.hoisted(() => ({ add: vi.fn(), close: vi.fn() }));
vi.mock("@/connect", () => ({ memoServiceClient: api }));
vi.mock("@/lib/toast", () => ({ toast, showErrorToast: vi.fn() }));
vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string, options?: { count: number }) => (options ? `${key} ${options.count}` : key),
}));

const owner = "users/alex";
const memo = (id: number, creator = owner, parent = "") =>
  create(MemoSchema, { name: `memos/${id}`, creator, parent, state: State.NORMAL });
const memos = [memo(1), memo(2), memo(3, "users/other"), memo(4, owner, "memos/1"), memo(5)];

function Cards() {
  const selection = useMemoSelection();
  const selected = useContext(SelectedMemoNamesContext);
  return [...(selection?.eligible ?? [])].map((name) => (
    <button key={name} type="button" aria-pressed={selected?.has(name)} onClick={() => selection?.toggle(name)}>
      {name}
    </button>
  ));
}

const list = (client: QueryClient, scope = "home", loaded = memos) => (
  <QueryClientProvider client={client}>
    <MemoSelectionProvider memos={loaded} outbox={[{ memo: memos[4] } as OutboxItem]} owner={owner} archived={false} scope={scope}>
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

it("requires confirmation before deleting the selected memos and does not offer undo", async () => {
  const client = new QueryClient();
  render(list(client));
  click("memos/1");
  click("memos/2");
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
