import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLAMP_PREVIEW_HEIGHT_PX, CLAMP_TRIGGER_HEIGHT_PX } from "@/components/ClampedSection";
import MemoBody from "@/components/MemoView/components/MemoBody";

const mockState = vi.hoisted(() => ({
  memo: {
    name: "memos/1",
    content: "",
    relations: [],
    attachments: [],
    reactions: [] as Array<{ reactionType: string; creator: string }>,
  },
  blurred: false,
  showBlurredContent: false,
  toggleBlurVisibility: vi.fn(),
  reactionClick: vi.fn(),
}));

vi.mock("@/utils/i18n", () => ({
  findNearestMatchedLanguage: (language: string) => language || "en",
  useTranslate: () => (key: string) => key,
}));

vi.mock("@/hooks/useCurrentUser", () => ({ default: () => undefined }));

vi.mock("@/contexts/MentionResolutionContext", () => ({
  useResolvedMentionUsernames: () => new Set<string>(),
}));

vi.mock("@/components/MemoEditor/MemoEditor", () => ({
  MemoEditor: ({ name }: { name: string }) => <div data-testid="memo-text">{mockState.memo.content ?? name}</div>,
}));

vi.mock("@/hooks/useMemoQueries", () => ({
  useUpdateMemo: () => ({ mutate: vi.fn() }),
}));

vi.mock("@/components/MemoMetadata", () => ({
  AttachmentGallery: () => null,
  MemoMetadataRows: () => null,
}));

vi.mock("@/components/MemoReactionListView", () => ({
  MemoReactionListView: ({ memo }: { memo: { reactions: unknown[] } }) =>
    memo.reactions.length > 0 ? (
      <button type="button" aria-label="memo-reaction" onClick={mockState.reactionClick}>
        Reaction
      </button>
    ) : null,
}));

vi.mock("@/components/MemoView/hooks", () => ({
  useMemoHandlers: () => ({
    handleMemoContentClick: vi.fn(),
    handleMemoContentDoubleClick: vi.fn(),
  }),
}));

vi.mock("@/components/MemoView/MemoViewContext", () => ({
  useMemoViewContext: () => ({
    memo: mockState.memo,
    parentPage: "",
    showBlurredContent: mockState.showBlurredContent,
    blurred: mockState.blurred,
    readonly: false,
    pending: undefined,
    openEditor: vi.fn(),
    openPreview: vi.fn(),
    toggleBlurVisibility: mockState.toggleBlurVisibility,
  }),
}));

const createMemo = (content: string, reactions: Array<{ reactionType: string; creator: string }> = []) => ({
  name: "memos/1",
  content,
  relations: [],
  attachments: [],
  reactions,
});

afterEach(() => {
  mockState.blurred = false;
  mockState.showBlurredContent = false;
  mockState.toggleBlurVisibility.mockReset();
  mockState.reactionClick.mockReset();
  vi.restoreAllMocks();
});

describe("<MemoBody /> compact body clamp", () => {
  it("keeps a buffer between the preview height and the fold trigger", () => {
    expect(CLAMP_TRIGGER_HEIGHT_PX).toBeGreaterThan(CLAMP_PREVIEW_HEIGHT_PX);
  });

  it("folds tall compact bodies and keeps them expanded across content changes", async () => {
    // jsdom has no layout; report every element as taller than the fold trigger.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(CLAMP_TRIGGER_HEIGHT_PX + 100);

    mockState.memo = createMemo("line 1\nline 2");
    const { rerender } = render(<MemoBody compact={true} />);

    await waitFor(() => expect(screen.getByRole("button", { name: /memo\.show-more/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /memo\.show-more/ }));
    expect(screen.getByRole("button", { name: /memo\.show-less/ })).toBeInTheDocument();

    mockState.memo = createMemo("line 1\nline 2 updated");
    rerender(<MemoBody compact={true} />);

    expect(screen.getByRole("button", { name: /memo\.show-less/ })).toBeInTheDocument();
  });

  it("renders no text view for a memo of attachments alone", () => {
    mockState.memo = createMemo("  \n");
    const { rerender } = render(<MemoBody />);
    expect(screen.queryByTestId("memo-text")).not.toBeInTheDocument();

    mockState.memo = createMemo("A caption");
    rerender(<MemoBody />);
    expect(screen.getByTestId("memo-text")).toHaveTextContent("A caption");
  });

  it("renders no clamp when compact is off", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(CLAMP_TRIGGER_HEIGHT_PX + 100);

    mockState.memo = createMemo("tall content");
    render(<MemoBody compact={false} />);

    expect(screen.queryByRole("button", { name: /memo\.show-more/ })).toBeNull();
  });

  it("renders the sensitive-content action as a button", () => {
    mockState.blurred = true;
    mockState.memo = createMemo("sensitive content");

    render(<MemoBody compact={false} />);

    const revealButton = screen.getByRole("button", { name: "memo.click-to-show-sensitive-content" });
    expect(revealButton.className).not.toMatch(/ring-/);

    fireEvent.click(revealButton);
    expect(mockState.toggleBlurVisibility).toHaveBeenCalledOnce();
  });

  it("scopes the sensitive-content overlay to the memo body", () => {
    mockState.blurred = true;
    mockState.memo = createMemo("sensitive content");

    render(<MemoBody compact={false} />);

    const revealButton = screen.getByRole("button", { name: "memo.click-to-show-sensitive-content" });
    const memoBody = revealButton.closest('[data-slot="memo-body"]');

    expect(memoBody).not.toBeNull();
    expect(memoBody).toHaveClass("relative", "w-full");
  });

  it("keeps reactions interactive while sensitive content is blurred", () => {
    mockState.blurred = true;
    mockState.memo = createMemo("sensitive content", [{ reactionType: "👍", creator: "users/alice" }]);

    render(<MemoBody compact={false} />);

    const reaction = screen.getByRole("button", { name: "memo-reaction" });
    const blurredContent = screen.getByText("sensitive content").closest(".blur-lg");

    expect(blurredContent).not.toBeNull();
    expect(blurredContent).not.toContainElement(reaction);
    expect(reaction.closest('[data-slot="memo-body"]')).toBeNull();

    fireEvent.click(reaction);
    expect(mockState.reactionClick).toHaveBeenCalledOnce();
  });
});
