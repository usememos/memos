import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MemoEditor, preloadMemoEditing } from "@/components/MemoEditor";
import { cacheService } from "@/components/MemoEditor/edit/services";
import { memoKeys } from "@/hooks/useMemoQueries";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";
import { MemoSchema, Visibility } from "@/types/proto/api/memo_service_pb";

vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));
vi.mock("@/hooks/useUserQueries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useUserQueries")>()),
  useTagCounts: () => ({ data: {} }),
  useUsersByUsernames: () => ({ data: undefined }),
  useUpdateUserEditorSetting: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => ({ name: "users/1" }) }));
vi.mock("@/contexts/AuthContext", () => ({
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
const clients = vi.hoisted(() => ({ getMemo: vi.fn(), updateMemo: vi.fn() }));
vi.mock("@/connect", () => ({ attachmentServiceClient: {}, memoServiceClient: clients, userServiceClient: {} }));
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

describe("MemoEditor edit saved elsewhere meanwhile", () => {
  it("saves nothing the other tab changed while this editor was open", async () => {
    const client = new QueryClient();
    const opened = create(MemoSchema, {
      name: "memos/plan",
      creator: "users/1",
      content: "Weekend trip plan",
      visibility: Visibility.PRIVATE,
    });
    client.setQueryData(memoKeys.detail(opened.name), opened);
    render(
      <QueryClientProvider client={client}>
        <MemoEditor mode="edit" name={opened.name} onCancel={vi.fn()} />
      </QueryClientProvider>,
    );
    await screen.findByRole("button", { name: "common.update" });

    // Another tab attaches a file and widens the audience; this page's queries follow.
    const savedElsewhere = create(MemoSchema, {
      ...opened,
      visibility: Visibility.PROTECTED,
      attachments: [create(AttachmentSchema, { name: "attachments/packing-list" })],
    });
    act(() => client.setQueryData(memoKeys.detail(opened.name), savedElsewhere));
    clients.getMemo.mockResolvedValue(savedElsewhere);

    fireEvent.click(screen.getByRole("button", { name: "common.update" }));

    await waitFor(() => expect(clients.getMemo).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "common.update" })).not.toBeDisabled());
    expect(clients.updateMemo).not.toHaveBeenCalled();
  });

  it("keeps text typed while a save runs, for the next save", async () => {
    const client = new QueryClient();
    const opened = create(MemoSchema, { name: "memos/list", creator: "users/1", content: "Milk", visibility: Visibility.PRIVATE });
    client.setQueryData(memoKeys.detail(opened.name), opened);
    clients.getMemo.mockResolvedValue(opened);
    let finishSave!: () => void;
    clients.updateMemo.mockImplementation(
      ({ memo }) => new Promise((resolve) => (finishSave = () => resolve(create(MemoSchema, { ...opened, content: memo.content })))),
    );
    const onConfirm = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <MemoEditor mode="edit" name={opened.name} onConfirm={onConfirm} />
      </QueryClientProvider>,
    );
    const save = await screen.findByRole("button", { name: "common.update" });
    const editor = screen.getByRole("textbox");
    const type = async (data: string) => {
      fireEvent(editor, new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data }));
      // The editor reports a change on the next frame.
      await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    };

    await type("Bread ");
    fireEvent.click(save);
    await waitFor(() => expect(clients.updateMemo).toHaveBeenCalledOnce());
    await type("Eggs ");
    await act(async () => finishSave());

    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(save);
    await waitFor(() => expect(clients.updateMemo).toHaveBeenCalledTimes(2));
    expect(clients.updateMemo.mock.lastCall?.[0].memo.content).toContain("Eggs");
    await act(async () => finishSave());
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith(opened.name));
  });

  it("keeps text typed while a save that changes nothing runs", async () => {
    const client = new QueryClient();
    const opened = create(MemoSchema, { name: "memos/list", creator: "users/1", content: "Milk", visibility: Visibility.PRIVATE });
    client.setQueryData(memoKeys.detail(opened.name), opened);
    let finishCheck!: () => void;
    clients.getMemo.mockReset().mockReturnValue(new Promise((resolve) => (finishCheck = () => resolve(opened))));
    const onCancel = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <MemoEditor mode="edit" name={opened.name} onCancel={onCancel} />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "common.update" }));
    await waitFor(() => expect(clients.getMemo).toHaveBeenCalledOnce());
    fireEvent(
      screen.getByRole("textbox"),
      new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "Eggs " }),
    );
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    await act(async () => finishCheck());

    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).toHaveTextContent("Eggs");
  });

  it("keeps a letter typed in the last moment of a save", async () => {
    const client = new QueryClient();
    const opened = create(MemoSchema, { name: "memos/list", creator: "users/1", content: "Milk", visibility: Visibility.PRIVATE });
    client.setQueryData(memoKeys.detail(opened.name), opened);
    clients.getMemo.mockReset().mockResolvedValue(opened);
    let finishSave!: () => void;
    clients.updateMemo
      .mockReset()
      .mockImplementation(
        ({ memo }) => new Promise((resolve) => (finishSave = () => resolve(create(MemoSchema, { ...opened, content: memo.content })))),
      );
    const onConfirm = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <MemoEditor mode="edit" name={opened.name} onConfirm={onConfirm} />
      </QueryClientProvider>,
    );
    const save = await screen.findByRole("button", { name: "common.update" });
    const editor = screen.getByRole("textbox");
    const type = (data: string) =>
      fireEvent(editor, new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data }));
    type("A");
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    fireEvent.click(save);
    await waitFor(() => expect(clients.updateMemo).toHaveBeenCalledOnce());

    // The editor reports this letter on the next frame, after the save has settled.
    const frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    type("B");
    await act(async () => finishSave());
    frame.mockRestore();

    expect(onConfirm).not.toHaveBeenCalled();
    expect(editor).toHaveTextContent("AB");
  });

  it("leaves no draft behind when the editor is gone before its save lands", async () => {
    const client = new QueryClient();
    const opened = create(MemoSchema, { name: "memos/list", creator: "users/1", content: "Milk", visibility: Visibility.PRIVATE });
    client.setQueryData(memoKeys.detail(opened.name), opened);
    clients.getMemo.mockReset().mockResolvedValue(opened);
    let finishSave!: () => void;
    clients.updateMemo
      .mockReset()
      .mockImplementation(
        ({ memo }) => new Promise((resolve) => (finishSave = () => resolve(create(MemoSchema, { ...opened, content: memo.content })))),
      );
    const onConfirm = vi.fn();
    const view = render(
      <QueryClientProvider client={client}>
        <MemoEditor mode="edit" name={opened.name} onConfirm={onConfirm} />
      </QueryClientProvider>,
    );
    fireEvent(
      await screen.findByRole("textbox"),
      new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "Bread " }),
    );
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    fireEvent.click(screen.getByRole("button", { name: "common.update" }));
    await waitFor(() => expect(clients.updateMemo).toHaveBeenCalledOnce());
    view.unmount();
    await act(async () => finishSave());

    expect(onConfirm).toHaveBeenCalledWith(opened.name);
  });

  it.each([
    ["while the save runs", true],
    ["after the save", false],
  ])("keeps a draft of the old text put back %s", async (_, duringSave) => {
    const client = new QueryClient();
    const opened = create(MemoSchema, { name: "memos/list", creator: "users/1", content: "Milk", visibility: Visibility.PRIVATE });
    client.setQueryData(memoKeys.detail(opened.name), opened);
    clients.getMemo.mockResolvedValue(opened);
    let finishSave!: () => void;
    clients.updateMemo
      .mockReset()
      .mockImplementation(
        ({ memo }) => new Promise((resolve) => (finishSave = () => resolve(create(MemoSchema, { ...opened, content: memo.content })))),
      );
    const renderEditor = () =>
      render(
        <QueryClientProvider client={client}>
          <MemoEditor mode="edit" name={opened.name} />
        </QueryClientProvider>,
      );
    const view = renderEditor();
    const save = await screen.findByRole("button", { name: "common.update" });
    const editor = screen.getByRole("textbox");
    const input = async (inputType: string, data?: string) => {
      fireEvent(editor, new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, data }));
      await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    };

    await input("insertText", "A");
    fireEvent.click(save);
    await waitFor(() => expect(clients.updateMemo).toHaveBeenCalledOnce());
    if (duringSave) {
      await input("deleteContentBackward");
      await act(async () => finishSave());
    } else {
      await input("insertText", "B");
      await act(async () => finishSave());
      await input("deleteContentBackward");
      await input("deleteContentBackward");
    }
    expect(editor).toHaveTextContent(/^Milk$/);
    view.unmount();

    // Opened again, the editor restores the draft over the memo as the save left it.
    renderEditor();
    expect(await screen.findByRole("textbox")).toHaveTextContent(/^Milk$/);
  });
});
