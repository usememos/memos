import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { forwardRef, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EditSession } from "@/components/MemoEditor/edit/EditSession";
import { initialEditorState } from "@/components/MemoEditor/edit/initialState";
import { EditorProvider, useEditorContext } from "@/components/MemoEditor/edit/state";
import type { EditorController } from "@/components/MemoEditor/edit/types/editorController";
import type { MemoSuggestion } from "@/lib/memo-suggestions";
import { SuggestTagsResponseSchema } from "@/types/proto/api/ai_service_pb";
import { type Memo, MemoSchema, Visibility } from "@/types/proto/api/memo_service_pb";

const mocks = vi.hoisted(() => ({
  tagSuggestionsEnabled: true,
  currentUser: { name: "users/test" } as { name: string } | undefined,
  suggestTags: vi.fn(),
  tagCounts: { work: 5, already: 2 } as Record<string, number>,
  lastOnSuggestTags: undefined as ((content: string) => void) | undefined,
  onSuggestTagsHistory: [] as Array<((content: string) => void) | undefined>,
  getEditorContent: undefined as (() => string) | undefined,
}));

vi.mock("@/connect", () => ({
  aiServiceClient: { suggestTags: mocks.suggestTags },
  memoServiceClient: { getMemo: vi.fn(), createMemo: vi.fn(), updateMemo: vi.fn() },
}));
vi.mock("@/contexts/InstanceContext", () => ({
  useInstance: () => ({
    profile: { aiFeatures: { tagSuggestions: mocks.tagSuggestionsEnabled, transcription: false } },
  }),
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ userGeneralSetting: { saveMediaMetadata: false }, userTagsSetting: undefined }),
}));
vi.mock("@/contexts/NewMemoContext", () => ({
  useNewMemo: () => ({ markNewMemo: vi.fn() }),
}));
vi.mock("@/contexts/SpaceContext", () => ({
  useSpaceByName: () => undefined,
  useSpaceContext: () => ({ spaces: [], isSpaceReady: true }),
}));
vi.mock("@/hooks/useCurrentUser", () => ({
  default: () => mocks.currentUser,
}));
vi.mock("@/hooks/useUserQueries", () => ({
  useTagCounts: () => ({ data: mocks.tagCounts }),
  useUsersByUsernames: () => ({ data: undefined }),
  userDetailQueryOptions: () => ({}),
  userUsageQueryOptions: () => ({ queryKey: ["user", "usage"] }),
}));
vi.mock("@/hooks/useSourceMode", () => ({
  useSourceMode: () => ["rich", vi.fn()] as const,
}));
vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string, params?: { name?: string }) => (params?.name ? `${key} ${params.name}` : key),
}));
vi.mock("@/components/MemoEditor/edit/Editor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/MemoEditor/edit/Editor")>();
  const RealEditor = actual.default;
  const SpyEditor = forwardRef<EditorController, Parameters<typeof RealEditor>[0]>(function SpyEditor(props, ref) {
    mocks.lastOnSuggestTags = props.onSuggestTags;
    mocks.onSuggestTagsHistory.push(props.onSuggestTags);
    return <RealEditor {...props} ref={ref} />;
  });
  return { ...actual, default: SpyEditor };
});

function StateProbe({ children }: { children: ReactNode }) {
  const { getState } = useEditorContext();
  mocks.getEditorContent = () => getState().content;
  return <>{children}</>;
}

const existingMemo = (name = "memos/existing", content = "Existing note #already", parent?: string): Memo =>
  create(MemoSchema, { name, creator: "users/test", content, visibility: Visibility.PRIVATE, parent });

function renderEditSession(options: {
  memo?: Memo;
  parentMemoName?: string;
  suggestions?: readonly MemoSuggestion[];
  onCancel?: () => void;
}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const draftKey = options.memo ? `users/test:${options.memo.name}` : "users/test:new";
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <EditorProvider
          initialEditorState={initialEditorState({
            memo: options.memo,
            draftKey,
            defaultVisibility: Visibility.PRIVATE,
            canChooseSpace: true,
          })}
        >
          <StateProbe>
            <EditSession
              draftKey={draftKey}
              memo={options.memo}
              parentMemoName={options.parentMemoName}
              suggestions={options.suggestions}
              defaultVisibility={Visibility.PRIVATE}
              onCancel={options.onCancel}
            />
          </StateProbe>
        </EditorProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("EditSession AI tag suggestions for existing memos (#6710)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.tagSuggestionsEnabled = true;
    mocks.currentUser = { name: "users/test" };
    mocks.lastOnSuggestTags = undefined;
    mocks.onSuggestTagsHistory = [];
    mocks.getEditorContent = undefined;
    localStorage.clear();
  });

  it("exposes AI tag suggestions on an existing top-level memo without showing contextual hints, filters existing tags, and inserts accepted tags", async () => {
    mocks.suggestTags.mockResolvedValue(create(SuggestTagsResponseSchema, { tags: ["already", "fresh-tag"] }));
    const onCancel = vi.fn();

    renderEditSession({
      memo: existingMemo(),
      suggestions: [{ id: "checklist", kind: "checklist", source: "view" }],
      onCancel,
    });

    await waitFor(() => expect(mocks.lastOnSuggestTags).toBeTypeOf("function"));
    // Contextual suggestions stay suppressed for existing memos.
    expect(screen.queryByRole("button", { name: "editor.format.task-list" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "editor.suggestions" })).not.toBeInTheDocument();

    await act(async () => {
      await mocks.lastOnSuggestTags?.("Existing note #already");
    });

    expect(mocks.suggestTags).toHaveBeenCalledWith(
      { content: "Existing note #already", candidateTags: ["work", "already"] },
      { signal: expect.anything() },
    );
    expect(screen.queryByRole("button", { name: "common.add-name #already" })).not.toBeInTheDocument();
    const chip = screen.getByRole("button", { name: "common.add-name #fresh-tag" });
    fireEvent.click(chip);

    await waitFor(() => expect(mocks.getEditorContent?.()).toContain("#fresh-tag"));
    expect(screen.queryByRole("button", { name: "common.add-name #fresh-tag" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(screen.queryByRole("group", { name: "editor.suggestions" })).not.toBeInTheDocument();
  });

  it("keeps AI tag suggestions disabled for replies/comments", () => {
    renderEditSession({
      parentMemoName: "memos/parent",
      suggestions: [{ id: "checklist", kind: "checklist", source: "view" }],
    });

    expect(mocks.lastOnSuggestTags).toBeUndefined();
    expect(screen.queryByRole("group", { name: "editor.suggestions" })).not.toBeInTheDocument();
  });

  it("keeps AI tag suggestions disabled when editing an existing comment", () => {
    renderEditSession({
      memo: existingMemo("memos/reply", "Existing reply", "memos/parent"),
      suggestions: [{ id: "checklist", kind: "checklist", source: "view" }],
    });

    expect(mocks.lastOnSuggestTags).toBeUndefined();
    expect(screen.queryByRole("group", { name: "editor.suggestions" })).not.toBeInTheDocument();
  });

  it("does not expose AI tag suggestions on existing memos when tagSuggestions is disabled", () => {
    mocks.tagSuggestionsEnabled = false;

    renderEditSession({ memo: existingMemo() });

    expect(mocks.lastOnSuggestTags).toBeUndefined();
    expect(screen.queryByRole("group", { name: "editor.suggestions" })).not.toBeInTheDocument();
  });
});
