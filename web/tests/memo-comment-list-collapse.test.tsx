import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MemoCommentListView from "@/components/MemoView/components/MemoCommentListView";
import { MemoBlurProvider } from "@/contexts/MemoBlurContext";

const state = vi.hoisted(() => ({
  includeComments: false,
  memo: { name: "memos/top", parent: undefined as string | undefined },
  commentAmount: 2,
  useMemoComments: vi.fn(),
  commentTags: [] as string[],
  userTagsSetting: undefined as { tags: Record<string, { blurContent: boolean }> } | undefined,
}));

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ isUserSettingsInitialized: true, userTagsSetting: state.userTagsSetting }) }));
vi.mock("@/hooks/useDevicePreferences", () => ({ useDevicePreferences: () => ({ includeComments: state.includeComments }) }));
vi.mock("@/components/MemoView/MemoViewContext", async () => ({
  MemoViewContext: (await import("react")).createContext(null),
  useMemoViewContext: () => ({ memo: state.memo, parentPage: "/" }),
  useMemoViewDerived: () => ({ isInMemoDetailPage: false, commentAmount: state.commentAmount }),
}));
vi.mock("@/hooks/useMemoQueries", () => ({
  createMemoLookupStore: () => ({}),
  useMemoComments: (name: string, options: { enabled: boolean }) => {
    state.useMemoComments(name, options);
    return {
      data: options.enabled
        ? {
            memos: [
              {
                name: "memos/c1",
                creator: "users/a",
                snippet: "First comment",
                content: "First comment",
                tags: state.commentTags,
                attachments: [{ name: "attachments/a1", type: "image/png", filename: "one.png" }],
              },
            ],
          }
        : undefined,
    };
  },
}));
vi.mock("@/hooks/useNearViewport", () => ({ useNearViewport: () => ({ ref: { current: null }, isNearViewport: true }) }));
vi.mock("@/hooks/useUserQueries", () => ({ useUsersByNames: () => ({ data: new Map() }) }));
vi.mock("@/components/MemoEditor/view/MemoContentView", () => ({ MemoContentView: () => null }));
vi.mock("@/components/UserAvatar", () => ({ default: () => null }));
vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string, options?: { count: number }) => (options ? `${key}:${options.count}` : key),
}));

const renderStrip = () =>
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <MemoBlurProvider>
          <MemoCommentListView />
        </MemoBlurProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );

describe("<MemoCommentListView>", () => {
  beforeEach(() => {
    state.includeComments = false;
    state.memo = { name: "memos/top", parent: undefined };
    state.commentAmount = 2;
    state.useMemoComments.mockReset();
    state.commentTags = [];
    state.userTagsSetting = undefined;
  });

  it("previews a memo's comments while lists leave comments out", () => {
    renderStrip();

    expect(screen.getByText("First comment")).toBeInTheDocument();
    expect(screen.queryByText(/view-all-count/)).not.toBeInTheDocument();
    expect(state.useMemoComments).toHaveBeenCalledWith("memos/top", expect.objectContaining({ enabled: true }));
  });

  it("keeps only the link to the thread while lists include the comments themselves", () => {
    state.includeComments = true;
    renderStrip();

    const link = screen.getByRole("link", { name: "memo.comment.view-all-count:2" });
    expect(link).toHaveAttribute("href", "/memos/top#memo-comments");
    expect(screen.queryByText("First comment")).not.toBeInTheDocument();
    expect(state.useMemoComments).toHaveBeenCalledWith("memos/top", expect.objectContaining({ enabled: false }));
  });

  it("still previews a comment's replies, which show under a thread and not in a list", () => {
    state.includeComments = true;
    state.memo = { name: "memos/comment", parent: "memos/top" };
    renderStrip();

    expect(screen.getByText("First comment")).toBeInTheDocument();
    expect(state.useMemoComments).toHaveBeenCalledWith("memos/comment", expect.objectContaining({ enabled: true }));
  });

  it("blurs the snippet and attachment count together and gives the link a neutral name", () => {
    state.commentTags = ["secret"];
    state.userTagsSetting = { tags: { secret: { blurContent: true } } };
    renderStrip();

    const preview = screen.getByText("First comment").closest<HTMLElement>("[inert]");
    expect(preview).toHaveClass("blur-sm");
    expect(preview).toContainElement(screen.getByText("1"));
    expect(screen.getByRole("link", { name: "editor.comment" })).toContainElement(preview);
  });

  it("previews a tagged comment in full when the tag is not set to blur", () => {
    state.commentTags = ["secret"];
    state.userTagsSetting = { tags: { secret: { blurContent: false } } };
    renderStrip();

    expect(screen.getByText("First comment").closest<HTMLElement>("[inert]")).toBeNull();
  });
});
