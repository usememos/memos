import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MemoEditor, preloadMemoEditing } from "@/components/MemoEditor";
import EditorSection from "@/components/Settings/EditorSection";
import { memoKeys } from "@/hooks/useMemoQueries";
import { MemoSchema, Visibility } from "@/types/proto/api/memo_service_pb";

vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));
const auth = vi.hoisted(() => ({
  editorSetting: undefined as { sourceMode?: boolean; focusMode?: boolean } | undefined,
  setUserEditorSetting: vi.fn(),
}));
const updateEditorSetting = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useUserQueries", () => ({
  useTagCounts: () => ({ data: {} }),
  useUsersByUsernames: () => ({ data: undefined }),
  useUpdateUserEditorSetting: () => ({ mutate: updateEditorSetting }),
}));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => ({ name: "users/1" }) }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    currentUser: { name: "users/1" },
    userGeneralSetting: {},
    userEditorSetting: auth.editorSetting,
    setUserEditorSetting: auth.setUserEditorSetting,
  }),
}));
vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ profile: {} }) }));
vi.mock("@/contexts/NewMemoContext", () => ({ useNewMemo: () => ({ markNewMemo: vi.fn() }) }));
vi.mock("@/hooks/useSpaceQueries", () => ({ useSpaces: () => ({ data: [] }) }));
vi.mock("@/contexts/SpaceContext", () => ({ useSpaceContext: () => ({ selectedSpaceName: undefined }) }));
vi.mock("@/connect", () => ({ attachmentServiceClient: {}, memoServiceClient: {}, userServiceClient: {} }));
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

// The editing session loads lazily; loaded once, it renders without suspending.
beforeAll(() => preloadMemoEditing());

afterEach(() => {
  auth.editorSetting = undefined;
  auth.setUserEditorSetting.mockReset();
  updateEditorSetting.mockReset();
});

const memo = create(MemoSchema, { name: "memos/plan", creator: "users/1", content: "Weekly plan", visibility: Visibility.PRIVATE });

const editExisting = () => {
  const client = new QueryClient();
  client.setQueryData(memoKeys.detail(memo.name), memo);
  return render(
    <QueryClientProvider client={client}>
      <MemoEditor mode="edit" name={memo.name} />
    </QueryClientProvider>,
  );
};

const focusModeEditor = (container: HTMLElement) => container.querySelector("[data-focus-mode]");

describe("editing in focus mode", () => {
  it("opens an existing memo in focus mode when the account asks for it", async () => {
    auth.editorSetting = { focusMode: true };
    const { container } = editExisting();
    await waitFor(() => expect(container.querySelector(".memo-editor-root")?.textContent).toBe(memo.content));
    expect(focusModeEditor(container)).not.toBeNull();
  });

  it("edits in place otherwise", async () => {
    const { container } = editExisting();
    await waitFor(() => expect(container.querySelector(".memo-editor-root")?.textContent).toBe(memo.content));
    expect(focusModeEditor(container)).toBeNull();
  });

  it("leaves a new memo's composer in place", () => {
    auth.editorSetting = { focusMode: true };
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoEditor draft={{ scope: "focus-mode-setting-test" }} />
      </QueryClientProvider>,
    );
    expect(focusModeEditor(container)).toBeNull();
  });

  it("saves the setting from Settings and keeps Markdown mode", () => {
    auth.editorSetting = { sourceMode: true, focusMode: false };
    render(<EditorSection />);
    fireEvent.click(screen.getByRole("switch", { name: "setting.editor.focus-mode" }));
    expect(updateEditorSetting).toHaveBeenLastCalledWith(expect.objectContaining({ sourceMode: true, focusMode: true }), expect.anything());
  });
});
