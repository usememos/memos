import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { useMemoActionHandlers } from "@/components/MemoActionMenu/hooks";
import { type Memo, MemoSchema } from "@/types/proto/api/memo_service_pb";

const api = vi.hoisted(() => ({ getMemo: vi.fn(), updateMemo: vi.fn() }));

vi.mock("@/connect", () => ({ memoServiceClient: api }));
vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ profile: { instanceUrl: "" } }) }));

const memo = (content: string): Memo => create(MemoSchema, { name: "memos/one", content });

it.each([
  ["handleCheckAllTaskListItemsClick", "- [ ] First\n- [x] Second", "- [x] First\n- [x] Second\n\nWritten on the phone"],
  ["handleUncheckAllTaskListItemsClick", "- [x] First\n- [ ] Second", "- [ ] First\n- [ ] Second\n\nWritten on the phone"],
] as const)("%s keeps a text saved elsewhere", async (action, shown, saved) => {
  api.getMemo.mockResolvedValue(memo(`${shown}\n\nWritten on the phone`));
  api.updateMemo.mockReset().mockImplementation(async ({ memo: update }: { memo: Memo }) => memo(update.content));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  const { result } = renderHook(() => useMemoActionHandlers({ memo: memo(shown), setDeleteDialogOpen: vi.fn() }), { wrapper });

  await act(() => result.current[action]());

  expect(api.updateMemo).toHaveBeenCalledOnce();
  expect(api.updateMemo.mock.calls[0][0].memo.content).toBe(saved);
});
