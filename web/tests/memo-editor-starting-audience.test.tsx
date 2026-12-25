import { Dialog } from "@base-ui/react/dialog";
import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type MemoDraftSeed, MemoEditor, preloadMemoEditing } from "@/components/MemoEditor";
import { draftKeyFor } from "@/components/MemoEditor/edit/draftKey";
import { cacheService } from "@/components/MemoEditor/edit/services";
import { DEVICE_PREFERENCES_KEY, getDevicePreferences, updateDevicePreferences } from "@/hooks/useDevicePreferences";
import { memoKeys } from "@/hooks/useMemoQueries";
import { type Memo, MemoSchema, Visibility } from "@/types/proto/api/memo_service_pb";

vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));
vi.mock("@/hooks/useUserQueries", () => ({
  useTagCounts: () => ({ data: {} }),
  useUsersByUsernames: () => ({ data: undefined }),
  useUpdateUserEditorSetting: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => ({ name: "users/1" }) }));
vi.mock("@/contexts/AuthContext", () => ({
  // The author's own default is the narrowest audience, so anything wider below comes from where the memo is written.
  useAuth: () => ({ userGeneralSetting: { memoVisibility: "PRIVATE" }, userEditorSetting: undefined, setUserEditorSetting: vi.fn() }),
}));
vi.mock("@/lib/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() }, showErrorToast: vi.fn() }));
vi.mock("@/contexts/InstanceContext", () => ({
  useInstance: () => ({ profile: {}, generalSetting: { weekStartDayOffset: 1 } }),
}));
vi.mock("@/contexts/NewMemoContext", () => ({ useNewMemo: () => ({ markNewMemo: vi.fn() }) }));
vi.mock("@/hooks/useSpaceQueries", () => ({ useSpaces: () => ({ data: [] }) }));
vi.mock("@/contexts/SpaceContext", () => ({
  useSpaceByName: () => undefined,
  useSpaceContext: () => ({ spaceByName: new Map([["spaces/work", { title: "Photo club" }]]), duplicateSpaceTitles: new Set() }),
}));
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

beforeAll(async () => {
  // The editing session loads lazily; loaded once, it renders without suspending.
  await preloadMemoEditing();
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
});

afterEach(() => cacheService.clearAll());

const PARENT = "memos/parent";

/** Mounts a composer; a parent, when given, is held by a query the way the detail page holds it. */
const mount = (draft: MemoDraftSeed, parent?: Partial<Memo>) => {
  const client = new QueryClient();
  if (parent) client.setQueryData(memoKeys.detail(PARENT), create(MemoSchema, { name: PARENT, ...parent } as Parameters<typeof create>[1]));
  render(
    <QueryClientProvider client={client}>
      <MemoEditor draft={draft} />
    </QueryClientProvider>,
  );
};

const audienceOptions = () => {
  fireEvent.click(screen.getByRole("button", { name: /memo\.audience\./ }));
  return screen.getAllByRole("menuitemradio").map((item) => item.textContent);
};

describe("MemoEditor calendar day", () => {
  it("keeps the time picker available after resetting a selected day to Now", () => {
    mount({ scope: "calendar:2024-02-29", createTime: new Date(2024, 1, 29) });
    fireEvent.click(screen.getByTitle("editor.set-time"));
    fireEvent.click(screen.getByRole("button", { name: "editor.reset-time" }));
    expect(screen.getByTitle("editor.set-time")).toHaveTextContent("Now");
  });

  it("preserves the calendar day when a filter rebuilds an equivalent Date", () => {
    const client = new QueryClient();
    const day = new Date(2024, 1, 29, 9, 30);
    const composer = (createTime: Date) => (
      <QueryClientProvider client={client}>
        <MemoEditor draft={{ scope: "home", createTime }} />
      </QueryClientProvider>
    );
    const { rerender } = render(composer(day));
    const initial = screen.getByTitle("editor.set-time").textContent;
    rerender(composer(new Date(day)));
    expect(screen.getByTitle("editor.set-time").textContent).toBe(initial);
  });
});

describe("MemoEditor focus mode", () => {
  afterEach(() => localStorage.removeItem(DEVICE_PREFERENCES_KEY));

  const editExisting = (parent = "") => {
    const client = new QueryClient();
    const memo = create(MemoSchema, {
      name: "memos/plan",
      creator: "users/1",
      content: "Weekly plan",
      visibility: Visibility.PRIVATE,
      parent,
    });
    client.setQueryData(memoKeys.detail(memo.name), memo);
    const onCancel = vi.fn();
    const { unmount } = render(
      <QueryClientProvider client={client}>
        <MemoEditor mode="edit" name={memo.name} onCancel={onCancel} />
      </QueryClientProvider>,
    );
    return { onCancel, unmount };
  };

  const expand = () => {
    fireEvent.click(screen.getByRole("button", { name: "common.add" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "editor.focus-mode" }));
  };

  it("remembers explicit expansion and minimization across edits", () => {
    const first = editExisting();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expand();
    expect(getDevicePreferences().editInFocusMode).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(first.onCancel).toHaveBeenCalledOnce();
    first.unmount();

    const next = editExisting();
    expect(screen.getByRole("dialog", { name: "editor.focus-mode" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "editor.exit-focus-mode" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(getDevicePreferences().editInFocusMode).toBe(false);
    next.unmount();

    editExisting();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.each(["Escape", "backdrop click"])("continues inline after %s without changing the next edit", (action) => {
    updateDevicePreferences({ editInFocusMode: true });
    const current = editExisting();
    const editor = screen.getByRole("textbox");
    expect(screen.getByRole("dialog", { name: "editor.focus-mode" })).toContainElement(editor);
    if (action === "Escape") {
      fireEvent.keyDown(editor, { key: "Escape" });
    } else {
      fireEvent.click(document.querySelector(".bg-mu-overlay")!);
    }
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox")).toBe(editor);
    expect(current.onCancel).not.toHaveBeenCalled();
    expect(getDevicePreferences().editInFocusMode).toBe(true);
    current.unmount();

    editExisting();
    expect(screen.getByRole("dialog", { name: "editor.focus-mode" })).toBeInTheDocument();
  });

  it.each([false, true])("keeps focus mode %s when switching from a restored draft to the current memo", (focused) => {
    updateDevicePreferences({ editInFocusMode: true });
    cacheService.saveNow(cacheService.key("users/1", draftKeyFor({ kind: "edit", name: "memos/plan" })), {
      content: "Older draft",
      attachments: [],
      baseUpdateTime: "older",
    });
    editExisting();
    if (!focused) fireEvent.click(screen.getByRole("button", { name: "editor.exit-focus-mode" }));

    // Another tab changes the default before we discard the draft.
    act(() => updateDevicePreferences({ editInFocusMode: !focused }));
    expect(screen.queryByRole("dialog") !== null).toBe(focused);
    fireEvent.click(screen.getByRole("button", { name: "offline.use-current" }));
    expect(screen.getByRole("textbox")).toHaveTextContent("Weekly plan");
    expect(screen.queryByRole("dialog") !== null).toBe(focused);
    expect(getDevicePreferences().editInFocusMode).toBe(!focused);
  });

  it("leaves new memos and comments inline and ignores their mode changes", () => {
    updateDevicePreferences({ editInFocusMode: true });
    const comment = editExisting(PARENT);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expand();
    fireEvent.click(screen.getByRole("button", { name: "editor.exit-focus-mode" }));
    expect(getDevicePreferences().editInFocusMode).toBe(true);
    comment.unmount();
    mount({ scope: "home" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expand();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(getDevicePreferences().editInFocusMode).toBe(true);
  });

  it("remembers the hosted caret without selecting the block when Escape dismisses the host", async () => {
    const onExit = vi.fn();
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoEditor draft={{ scope: "global" }} onFocusModeExit={onExit} />
      </QueryClientProvider>,
    );
    const editor = screen.getByRole("textbox");
    fireEvent(editor, new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "Draft" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "editor.save" })).not.toHaveAttribute("aria-disabled", "true"));
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(onExit).toHaveBeenCalledOnce();
    unmount();
    const key = cacheService.key("users/1", "new:global");
    const caret = { block: 0, offset: 5 };
    expect(cacheService.loadCursor(key, "rich")).toEqual({ anchor: caret, focus: caret });
    cacheService.clear(key);
  });

  it("gives the inline link dialog its own backdrop", async () => {
    mount({ scope: "home" });
    fireEvent.click(screen.getByRole("button", { name: "common.add" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "editor.insert-menu.link-memo" }));
    expect(await screen.findByRole("dialog")).not.toHaveAttribute("data-nested");
    expect(document.querySelector(".mu-dialog-backdrop")).toBeInTheDocument();
  });

  it("shows a backdrop inside a non-modal panel and dismisses only one layer per Escape", () => {
    const onPanelChange = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Dialog.Root open modal={false} onOpenChange={onPanelChange}>
          <Dialog.Portal>
            <Dialog.Popup initialFocus={false}>
              <MemoEditor draft={{ scope: "calendar:2024-02-29" }} />
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "common.add" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "editor.focus-mode" }));
    const frame = screen.getByRole("dialog", { name: "editor.focus-mode" });
    expect(document.querySelector(".bg-mu-overlay")).toBeInTheDocument();

    // Like the editor's link popover, this input lives directly in the dialog.
    const input = document.createElement("input");
    frame.append(input);
    input.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(frame).toHaveAttribute("role", "dialog");
    input.remove();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "editor.focus-mode" })).not.toBeInTheDocument();
    expect(onPanelChange).not.toHaveBeenCalled();
  });

  it("dismisses slash suggestions before the dialog on Escape", async () => {
    mount({ scope: "home" });
    fireEvent.click(screen.getByRole("button", { name: "common.add" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "editor.focus-mode" }));
    const editor = screen.getByRole("textbox");
    fireEvent(editor, new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "/" }));
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("the audience a composer starts with", () => {
  it("is the author's default for a memo outside a Space", () => {
    mount({ scope: "home" });
    expect(screen.getByRole("button", { name: "memo.audience.private" })).toBeInTheDocument();
  });

  it("identifies a fixed Space in focus mode without duplicating the audience or remounting the editor", () => {
    mount({ scope: "home", space: "spaces/work" });
    const editor = screen.getByRole("textbox");
    fireEvent.click(screen.getByRole("button", { name: "common.add" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "editor.focus-mode" }));
    expect(screen.getByRole("dialog", { name: "editor.focus-mode" })).toContainElement(editor);
    expect(screen.getByText("Photo club")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "memo.audience.space" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "editor.exit-focus-mode" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox")).toBe(editor);
  });

  it("is the Space's members for a memo composed into a Space", () => {
    mount({ scope: "home", space: "spaces/work" });
    expect(screen.getByRole("button", { name: "memo.audience.space" })).toBeInTheDocument();
  });

  it("is the parent's audience for a comment", () => {
    mount({ parent: PARENT }, { visibility: Visibility.PUBLIC });
    expect(screen.getByRole("button", { name: "memo.audience.public" })).toBeInTheDocument();
    expect(audienceOptions()).not.toContain("memo.audience.space");
  });

  it("shares a comment on a Space memo with the Space's members, and offers that audience", () => {
    mount({ parent: PARENT }, { visibility: Visibility.SPACE, space: "spaces/work" });
    expect(screen.getByRole("button", { name: "memo.audience.space" })).toBeInTheDocument();
    expect(audienceOptions()).toContain("memo.audience.space");
  });

  it("falls back to the author's default while no query holds the parent", () => {
    mount({ parent: PARENT });
    expect(screen.getByRole("button", { name: "memo.audience.private" })).toBeInTheDocument();
  });
});
