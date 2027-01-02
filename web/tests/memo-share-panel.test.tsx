import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MemoSharePanel from "@/components/MemoDetailSidebar/MemoSharePanel";

const state = vi.hoisted(() => ({
  sharesQuery: {
    data: undefined as unknown[] | undefined,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  },
  createMutateAsync: vi.fn(),
  deleteMutateAsync: vi.fn(),
}));

vi.mock("@/hooks/useMemoShareQueries", () => ({
  getShareUrl: (id: string) => `https://example.com/s/${id}`,
  useMemoShares: () => state.sharesQuery,
  useCreateMemoShare: () => ({ mutateAsync: state.createMutateAsync, isPending: false }),
  useDeleteMemoShare: () => ({ mutateAsync: state.deleteMutateAsync, isPending: false }),
}));

vi.mock("@/lib/toast", () => ({
  showErrorToast: vi.fn(),
  toast: { add: vi.fn() },
}));

vi.mock("@/i18n", () => ({
  default: { language: "en" },
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string) => key,
}));

describe("MemoSharePanel", () => {
  beforeEach(() => {
    state.sharesQuery = {
      data: [],
      isLoading: false,
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
    };
  });

  it("shows an error with a retry action instead of the empty state when loading share links fails", () => {
    const refetch = vi.fn();
    state.sharesQuery = {
      data: undefined,
      isLoading: false,
      isError: true,
      isFetching: false,
      refetch,
    };

    render(<MemoSharePanel open onClose={vi.fn()} memoName="memos/1" />);

    expect(screen.queryByText("memo.share.no-links")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("memo.share.load-failed");

    fireEvent.click(screen.getByRole("button", { name: "search.retry" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("shows the empty state when share links load successfully with no items", () => {
    render(<MemoSharePanel open onClose={vi.fn()} memoName="memos/1" />);

    expect(screen.getByText("memo.share.no-links")).toBeInTheDocument();
  });
});
