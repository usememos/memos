import { create } from "@bufbuild/protobuf";
import { act, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import MemoView from "@/components/MemoView";
import { useMemoViewContext } from "@/components/MemoView/MemoViewContext";
import { State } from "@/types/proto/api/common_pb";
import { type Memo, MemoSchema } from "@/types/proto/api/memo_service_pb";

const state = vi.hoisted(() => ({
  pending: undefined as unknown,
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string) => key,
  translate: (key: string) => key,
}));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => ({ name: "users/alice" }) }));
vi.mock("@/hooks/useCanManageMemo", () => ({ useCanManageMemo: () => true }));
vi.mock("@/hooks/useOutbox", () => ({ usePendingMemo: () => state.pending }));
vi.mock("@/contexts/MemoBlurContext", () => ({ useMemoBlur: () => ({ hidden: false, toggle: vi.fn() }) }));
vi.mock("@/contexts/MentionResolutionContext", () => ({ useResolvedUser: () => undefined }));
vi.mock("@/components/ColumnGrid/ColumnGridContext", () => ({
  useColumnGridUntrapped: () => ({ setUntrappedKey: vi.fn(), clearUntrappedKey: vi.fn() }),
}));
vi.mock("@/components/PagedMemoList/MemoSelectionContext", () => ({
  SelectedMemoNamesContext: { Provider: ({ children }: { children: React.ReactNode }) => children },
  useMemoSelection: () => undefined,
}));
vi.mock("@/components/MemoView/hooks", () => ({
  useImagePreview: () => ({ previewState: { items: [], open: false, index: 0 }, openPreview: vi.fn(), setPreviewOpen: vi.fn() }),
}));
vi.mock("@/components/MemoView/components", () => ({
  MemoHeader: () => null,
  MemoBody: () => {
    const { isEditing } = useMemoViewContext();
    return <div data-testid="memo-body">{isEditing ? "editing" : "body"}</div>;
  },
  MemoCommentListView: () => null,
  MemoParentStripView: () => null,
  SyncFailureNotice: () => null,
}));

const memoInState = (state: State.ARCHIVED | State.NORMAL): Memo =>
  create(MemoSchema, {
    name: "memos/1",
    creator: "users/alice",
    content: "- [ ] Task",
    state,
  });

describe("MemoView archived inline editor", () => {
  it("does not open the inline editor for an archived memo with a queued offline edit", () => {
    const memo = memoInState(State.ARCHIVED);
    state.pending = { record: { state: "queued" }, memo };
    const ref = createRef<{ openEditor: () => void }>();

    render(
      <MemoryRouter>
        <MemoView ref={ref} memo={memo} />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("memo-body")).toHaveTextContent("body");
    act(() => ref.current?.openEditor());
    expect(screen.getByTestId("memo-body")).toHaveTextContent("body");
  });

  it("still opens the inline editor for a pending new memo", () => {
    const memo = memoInState(State.NORMAL);
    state.pending = { record: { state: "queued" }, memo };
    const ref = createRef<{ openEditor: () => void }>();

    render(
      <MemoryRouter>
        <MemoView ref={ref} memo={memo} />
      </MemoryRouter>,
    );

    act(() => ref.current?.openEditor());
    expect(screen.getByTestId("memo-body")).toHaveTextContent("editing");
  });
});
