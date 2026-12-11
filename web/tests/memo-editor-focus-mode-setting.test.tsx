import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { useState, useSyncExternalStore } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MemoEditor, preloadMemoEditing } from "@/components/MemoEditor";
import { draftKeyFor } from "@/components/MemoEditor/edit/draftKey";
import { cacheService } from "@/components/MemoEditor/edit/services";
import EditorSection from "@/components/Settings/EditorSection";
import { useUpdateEditorSetting } from "@/hooks/useEditorSetting";
import { memoKeys } from "@/hooks/useMemoQueries";
import { MemoSchema, Visibility } from "@/types/proto/api/memo_service_pb";

vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));
type EditorSettingValue = { sourceMode?: boolean; focusMode?: boolean } | undefined;
// The account's EDITOR setting, shared by every useAuth caller the way AuthContext shares it.
const editorSetting = vi.hoisted(() => {
  let value: { sourceMode?: boolean; focusMode?: boolean } | undefined;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: { sourceMode?: boolean; focusMode?: boolean } | undefined) => {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});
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
    userEditorSetting: useSyncExternalStore(editorSetting.subscribe, editorSetting.get),
    setUserEditorSetting: editorSetting.set,
  }),
}));
vi.mock("@/lib/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() }, showErrorToast: vi.fn() }));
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
  editorSetting.set(undefined);
  updateEditorSetting.mockReset();
  cacheService.clearAll();
});

const memo = create(MemoSchema, { name: "memos/plan", creator: "users/1", content: "Weekly plan", visibility: Visibility.PRIVATE });
const comment = create(MemoSchema, {
  name: "memos/reply",
  creator: "users/1",
  content: "A reply",
  visibility: Visibility.PRIVATE,
  parent: memo.name,
});

const editExisting = (subject = memo, onCancel?: () => void) => {
  const client = new QueryClient();
  client.setQueryData(memoKeys.detail(subject.name), subject);
  return render(
    <QueryClientProvider client={client}>
      <MemoEditor mode="edit" name={subject.name} onCancel={onCancel} />
    </QueryClientProvider>,
  );
};

const focusModeEditor = (container: HTMLElement) => container.querySelector("[data-focus-mode]");
const loaded = (container: HTMLElement, content: string) =>
  waitFor(() => expect(container.querySelector(".memo-editor-root")?.textContent).toBe(content));

describe("editing in focus mode", () => {
  it("enters focus mode once an existing memo is open, when the account asks for it", async () => {
    editorSetting.set({ focusMode: true });
    const { container } = editExisting();
    await loaded(container, memo.content);
    await waitFor(() => expect(focusModeEditor(container)).not.toBeNull());
  });

  it("closes the edit when leaving the focus mode it opened in, keeping the draft", async () => {
    editorSetting.set({ focusMode: true });
    const onCancel = vi.fn();
    const { container } = editExisting(memo, onCancel);
    await waitFor(() => expect(focusModeEditor(container)).not.toBeNull());
    const draftKey = cacheService.key("users/1", draftKeyFor({ kind: "edit", name: memo.name }));
    cacheService.saveNow(draftKey, { content: "Unsaved words", attachments: [] });

    fireEvent.click(screen.getAllByRole("button", { name: "editor.exit-focus-mode" })[0]);

    expect(onCancel).toHaveBeenCalledOnce();
    expect(cacheService.loadDraft(draftKey).content).toBe("Unsaved words");
  });

  it("lets the host respond to focus mode before the view transition captures the new frame", async () => {
    editorSetting.set({ focusMode: true });
    // Like the memo grid, which untraps the card's tile through state; the capture must see it done.
    const Host = () => {
      const [untrapped, setUntrapped] = useState(false);
      return (
        <div data-untrapped={untrapped}>
          <MemoEditor mode="edit" name={memo.name} onFocusModeChange={setUntrapped} />
        </div>
      );
    };
    const untrappedAtCapture: (string | undefined)[] = [];
    // Like the browser: the update runs in a later task, and the new frame is captured right after it.
    const startViewTransition = vi.fn((update: () => void) => {
      const done = new Promise<void>((resolve) =>
        setTimeout(() => {
          update();
          untrappedAtCapture.push(container.querySelector<HTMLElement>("[data-untrapped]")?.dataset.untrapped);
          resolve();
        }),
      );
      return { ready: done, finished: done, updateCallbackDone: done, skipTransition() {} };
    });
    Object.assign(document, { startViewTransition });
    const client = new QueryClient();
    client.setQueryData(memoKeys.detail(memo.name), memo);
    const { container } = render(
      <QueryClientProvider client={client}>
        <Host />
      </QueryClientProvider>,
    );
    try {
      await waitFor(() => expect(focusModeEditor(container)).not.toBeNull());
      expect(untrappedAtCapture).toEqual(["true"]);
    } finally {
      delete (document as { startViewTransition?: unknown }).startViewTransition;
    }
  });

  it("edits in place otherwise", async () => {
    const { container } = editExisting();
    await loaded(container, memo.content);
    expect(focusModeEditor(container)).toBeNull();
  });

  it("edits a comment in place", async () => {
    editorSetting.set({ focusMode: true });
    const { container } = editExisting(comment);
    await loaded(container, comment.content);
    expect(focusModeEditor(container)).toBeNull();
  });

  it("leaves a new memo's composer in place", () => {
    editorSetting.set({ focusMode: true });
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoEditor draft={{ scope: "focus-mode-setting-test" }} />
      </QueryClientProvider>,
    );
    expect(focusModeEditor(container)).toBeNull();
  });

  it("stays in place after leaving focus mode and starting again from the current memo", async () => {
    editorSetting.set({ focusMode: true });
    // A draft from an older version of the memo, so the session offers the current memo instead.
    cacheService.saveNow(cacheService.key("users/1", draftKeyFor({ kind: "edit", name: memo.name })), {
      content: "Older draft",
      attachments: [],
      baseUpdateTime: "older",
    });
    const { container } = editExisting();
    await waitFor(() => expect(focusModeEditor(container)).not.toBeNull());

    fireEvent.click(screen.getAllByRole("button", { name: "editor.exit-focus-mode" })[0]);
    await waitFor(() => expect(focusModeEditor(container)).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "offline.use-current" }));

    await loaded(container, memo.content);
    expect(focusModeEditor(container)).toBeNull();
  });

  it("saves the setting from Settings without touching Markdown mode", () => {
    editorSetting.set({ sourceMode: true, focusMode: false });
    render(<EditorSection />);
    fireEvent.click(screen.getByRole("switch", { name: "setting.editor.focus-mode" }));
    expect(updateEditorSetting).toHaveBeenLastCalledWith(
      { editorSetting: expect.objectContaining({ sourceMode: true, focusMode: true }), paths: ["focus_mode"] },
      expect.anything(),
    );
  });

  it("reverts only the field whose save failed", () => {
    const { result } = renderHook(() => useUpdateEditorSetting());
    act(() => result.current({ sourceMode: true }));
    act(() => result.current({ focusMode: true }));
    const [, sourceModeSave] = updateEditorSetting.mock.calls[0];
    act(() => sourceModeSave.onError(new Error("unavailable")));
    expect(editorSetting.get()).toEqual(expect.objectContaining({ sourceMode: false, focusMode: true }) as EditorSettingValue);
  });
});
