import { create } from "@bufbuild/protobuf";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLAMP_PREVIEW_HEIGHT_PX, CLAMP_TRIGGER_HEIGHT_PX } from "@/components/ClampedSection";
import MemoBody from "@/components/MemoView/components/MemoBody";
import { type Attachment, AttachmentSchema } from "@/types/proto/api/attachment_service_pb";
import { State } from "@/types/proto/api/common_pb";

const mockState = vi.hoisted(() => ({
  memo: {
    name: "memos/1",
    content: "",
    relations: [],
    attachments: [] as Attachment[],
    reactions: [] as Array<{ reactionType: string; creator: string }>,
    state: undefined as State | undefined,
  },
  blurred: false,
  readonly: true,
  handlerReadonly: undefined as boolean | undefined,
  reactionClick: vi.fn(),
}));

vi.mock("@/utils/i18n", () => ({
  findNearestMatchedLanguage: (language: string) => language || "en",
  useTranslate: () => (key: string) => key,
}));

vi.mock("@/contexts/MentionResolutionContext", () => ({
  useResolvedMentionUsernames: () => new Set<string>(),
}));

vi.mock("@/components/MemoEditor/MemoEditor", () => ({
  MemoEditor: ({ name }: { name: string }) => <div data-testid="memo-text">{mockState.memo.content ?? name}</div>,
}));

vi.mock("@/hooks/useMemoQueries", () => ({
  useUpdateMemo: () => ({ mutate: vi.fn() }),
}));

vi.mock("@/components/MemoMetadata", async () => ({
  AttachmentGallery: (await import("@/components/MemoMetadata/Attachment/AttachmentListView")).AttachmentGallery,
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
  useMemoHandlers: (options: { readonly: boolean }) => {
    mockState.handlerReadonly = options.readonly;
    return {
      handleMemoContentClick: vi.fn(),
      handleMemoContentDoubleClick: vi.fn(),
    };
  },
}));

vi.mock("@/components/MemoView/MemoViewContext", () => ({
  useMemoViewContext: () => ({
    memo: mockState.memo,
    parentPage: "",
    blur: { hidden: mockState.blurred },
    readonly: mockState.readonly,
    pending: undefined,
    openEditor: vi.fn(),
    openPreview: vi.fn(),
  }),
}));

const createMemo = (content: string, reactions: Array<{ reactionType: string; creator: string }> = []) => ({
  name: "memos/1",
  content,
  relations: [],
  attachments: [],
  reactions,
  state: State.NORMAL,
});

afterEach(() => {
  mockState.blurred = false;
  mockState.readonly = true;
  mockState.handlerReadonly = undefined;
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

  it("keeps an archived memo body read-only even when the memo is manageable", () => {
    mockState.readonly = false;
    mockState.memo = { ...createMemo("- [ ] Task"), state: State.ARCHIVED };

    render(<MemoBody />);

    expect(mockState.handlerReadonly).toBe(true);
  });

  it("keeps text and gallery tiles mounted and inert together until revealed", () => {
    mockState.blurred = true;
    mockState.memo = createMemo("sensitive content");
    mockState.memo.attachments = [create(AttachmentSchema, { name: "attachments/photo", filename: "photo.png", type: "image/png" })];
    const { rerender } = render(<MemoBody compact />);
    const text = screen.getByTestId("memo-text");
    const image = screen.getByAltText("photo.png");
    const body = text.closest("[data-slot=memo-body]");
    expect(body).toHaveAttribute("inert");
    expect(body?.querySelector('[data-slot="spoiler"]')).toHaveAttribute("aria-hidden", "true");
    expect(body?.querySelector('[data-slot="clamped-content"] > [data-slot="attachment-gallery"]')).toContainElement(image);

    mockState.blurred = false;
    rerender(<MemoBody compact />);
    expect(screen.getByTestId("memo-text")).toBe(text);
    expect(screen.getByAltText("photo.png")).toBe(image);
    expect(body).not.toHaveAttribute("inert");
    expect(body?.querySelector('[data-slot="spoiler"]')).toBeNull();
  });

  it("keeps reactions interactive while sensitive content is blurred", () => {
    mockState.blurred = true;
    mockState.memo = createMemo("sensitive content", [{ reactionType: "👍", creator: "users/alice" }]);

    render(<MemoBody compact={false} />);

    const reaction = screen.getByRole("button", { name: "memo-reaction" });
    const blurredContent = screen.getByText("sensitive content").closest("[inert]");

    expect(blurredContent).not.toBeNull();
    expect(blurredContent).not.toContainElement(reaction);
    expect(reaction.closest('[data-slot="memo-body"]')).toBeNull();

    fireEvent.click(reaction);
    expect(mockState.reactionClick).toHaveBeenCalledOnce();
  });
});
