import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { memoKeys } from "@/hooks/useMemoQueries";
import MemoDetail from "@/pages/MemoDetail";
import { type Memo, MemoSchema } from "@/types/proto/api/memo_service_pb";

const state = vi.hoisted(() => ({ getMemo: vi.fn(), listMemos: vi.fn(), pending: [] as unknown[] }));

vi.mock("@/connect", () => ({ memoServiceClient: { getMemo: state.getMemo, listMemos: state.listMemos } }));
vi.mock("@/hooks/useOutbox", () => ({ usePendingComments: () => state.pending }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ currentUser: { name: "users/alice" }, isInitialized: true }) }));
vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ isInitialized: true }) }));
vi.mock("@/contexts/AppSidebarContext", () => ({ useAppSidebar: () => ({ setMemoDetail: vi.fn() }) }));
vi.mock("@/contexts/SpaceContext", () => ({ useSpaceRole: () => undefined }));
vi.mock("@/components/MemoView", () => ({ default: () => null }));
vi.mock("@/components/MemoCommentSection", () => ({
  default: ({ comments }: { comments: Memo[] }) => comments.map((comment) => <p key={comment.name}>{comment.content}</p>),
}));
vi.mock("@/contexts/MentionResolutionContext", () => ({
  MentionResolutionProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));

const PARENT = "memos/parent";
const comment = (id: string, content: string) => create(MemoSchema, { name: `memos/${id}`, content, parent: PARENT });
const shown = () => screen.getAllByText(/comment$/).map((element) => element.textContent);

describe("<MemoDetail> comments still in the outbox", () => {
  it("lead the thread newest first, where they stay once the server has them", async () => {
    // The outbox gives its items oldest first; the server lists comments newest first.
    state.pending = [comment("third", "third comment"), comment("fourth", "fourth comment")];
    state.getMemo.mockResolvedValue(create(MemoSchema, { name: PARENT, content: "Plan", commentCount: 2 }));
    state.listMemos.mockResolvedValue({ memos: [comment("second", "second comment"), comment("first", "first comment")] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/${PARENT}`]}>
          <Routes>
            <Route path="/memos/:uid" element={<MemoDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText("first comment");
    expect(shown()).toEqual(["fourth comment", "third comment", "second comment", "first comment"]);

    // The server confirms the older one: for a moment it is in both. The fetched copy shows, in the same place.
    state.listMemos.mockResolvedValue({
      memos: [comment("third", "third saved comment"), comment("second", "second comment"), comment("first", "first comment")],
    });
    await act(() => client.invalidateQueries({ queryKey: memoKeys.comments(PARENT) }));
    await screen.findByText("third saved comment");
    expect(shown()).toEqual(["fourth comment", "third saved comment", "second comment", "first comment"]);
    client.clear();
  });
});
