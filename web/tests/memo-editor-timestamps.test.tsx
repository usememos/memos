import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DraftTime } from "@/components/MemoEditor/edit/components/DraftTime";
import { TimestampPopover } from "@/components/MemoEditor/edit/components/TimestampPopover";
import { memoService } from "@/components/MemoEditor/edit/services/memoService";
import { createInitialState, EditorProvider, useEditorContext } from "@/components/MemoEditor/edit/state";
import { type Memo, MemoSchema } from "@/types/proto/api/memo_service_pb";
import { clientSaveOperations as ops } from "./helpers/memo-save-operations";

const clients = vi.hoisted(() => ({ getMemo: vi.fn(), updateMemo: vi.fn() }));
vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ generalSetting: { weekStartDayOffset: 1 } }) }));
vi.mock("@/connect", () => ({
  attachmentServiceClient: { createAttachment: vi.fn() },
  memoServiceClient: clients,
}));
vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));

const originalCreate = new Date(2020, 0, 1, 10, 20, 30);
const originalUpdate = new Date(2020, 0, 2, 11, 22, 33);
const customTime = new Date(2024, 1, 29, 12, 34, 56);
let editor: ReturnType<typeof useEditorContext>;

function Probe() {
  editor = useEditorContext();
  return <TimestampPopover />;
}

function renderEditor() {
  const memo = create(MemoSchema, {
    name: "memos/timestamps",
    content: "Original content",
    createTime: timestampFromDate(originalCreate),
    updateTime: timestampFromDate(originalUpdate),
  });
  clients.getMemo.mockResolvedValue(memo);
  render(
    <EditorProvider initialEditorState={{ ...createInitialState(), ...memoService.fromMemo(memo) }}>
      <Probe />
    </EditorProvider>,
  );
  fireEvent.click(screen.getByRole("button"));
  return memo;
}

describe("memo editor timestamps", () => {
  beforeEach(() => {
    clients.updateMemo.mockImplementation(async ({ memo }: { memo: Memo }) => memo);
  });

  it("associates the input label and clears its invalid state after a valid edit", () => {
    renderEditor();
    const input = screen.getByRole("textbox", { name: "common.created-at" });
    expect(screen.getByText("common.created-at")).toHaveAttribute("for", input.id);

    fireEvent.change(input, { target: { value: "invalid" } });
    fireEvent.blur(input);
    expect(input).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(input, { target: { value: "2024-02-29 12:34:56" } });
    expect(input).toHaveAttribute("aria-invalid", "false");
    expect(editor.getState().timestamps.createTime).toEqual(customTime);
  });

  it.each([
    ["Arabic-Indic", "\u0662\u0660\u0662\u0664-\u0660\u0662-\u0662\u0669 \u0661\u0662:\u0663\u0664:\u0665\u0666"],
    ["Persian", "\u06f2\u06f0\u06f2\u06f4-\u06f0\u06f2-\u06f2\u06f9 \u06f1\u06f2:\u06f3\u06f4:\u06f5\u06f6"],
    ["fullwidth", "\uff12\uff10\uff12\uff14-\uff10\uff12-\uff12\uff19 \uff11\uff12:\uff13\uff14:\uff15\uff16"],
  ])("accepts a timestamp typed with %s digits", (_name, typed) => {
    renderEditor();
    const input = screen.getByRole("textbox", { name: "common.created-at" });

    fireEvent.change(input, { target: { value: typed } });
    fireEvent.blur(input);

    expect(input).toHaveAttribute("aria-invalid", "false");
    expect(editor.getState().timestamps.createTime).toEqual(customTime);
  });

  it.each([
    [0, "createTime", "create_time"],
    [1, "updateTime", "update_time"],
  ] as const)("saves %s after dismissing the focused input with Escape", async (index, field, path) => {
    const memo = renderEditor();
    const input = screen.getAllByRole("textbox")[index];
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "2024-02-29 12:34:56" } });
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());

    await memoService.save(editor.getState(), { memoName: memo.name }, ops);

    expect(clients.updateMemo).toHaveBeenCalledOnce();
    const request = clients.updateMemo.mock.calls[0][0];
    expect(request.updateMask.paths).toEqual([path]);
    expect(request.memo[field]).toEqual(timestampFromDate(customTime));
  });

  it.each(["2024-02-30 12:34:56", "2024-13-01 12:34:56", "2024-02-29 24:34:56", "invalid"])(
    "rejects invalid local time %s without changing the saved timestamp",
    async (value) => {
      const memo = renderEditor();
      const input = screen.getAllByRole("textbox")[0];
      fireEvent.change(input, { target: { value } });
      fireEvent.blur(input);
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(editor.getState().timestamps.createTime).toEqual(originalCreate);
      await memoService.save(editor.getState(), { memoName: memo.name }, ops);
      expect(clients.updateMemo).not.toHaveBeenCalled();
    },
  );

  it.each(["common.created-at", "common.last-updated-at"])(
    "does not save an intermediate %s when the final edit is invalid",
    async (label) => {
      const memo = renderEditor();
      const input = screen.getByRole("textbox", { name: label });
      act(() => input.focus());
      fireEvent.change(input, { target: { value: "2024-02-29 12:34:56" } });
      fireEvent.change(input, { target: { value: "2023-02-29 12:34:56" } });
      fireEvent.keyDown(input, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());

      await memoService.save(editor.getState(), { memoName: memo.name }, ops);

      expect(clients.updateMemo).not.toHaveBeenCalled();
    },
  );

  it("automatically updates the modification time for content edits", async () => {
    const memo = renderEditor();
    const state = { ...editor.getState(), content: "Changed content" };
    await memoService.save(state, { memoName: memo.name }, ops);
    const request = clients.updateMemo.mock.calls[0][0];
    expect(request.updateMask.paths).toEqual(["content", "update_time"]);
    expect(request.memo.updateTime).toBeUndefined();
    expect(request.memo.createTime).toBeUndefined();
  });

  it("keeps the explicitly chosen modification time when content also changes", async () => {
    const memo = renderEditor();
    const input = screen.getAllByRole("textbox")[1];
    fireEvent.change(input, { target: { value: "2024-02-29 12:34:56" } });
    // Saving must see the edit even if the input has not blurred yet.
    await memoService.save({ ...editor.getState(), content: "Changed content" }, { memoName: memo.name }, ops);
    const request = clients.updateMemo.mock.calls[0][0];
    expect(request.updateMask.paths).toEqual(["content", "update_time"]);
    expect(request.memo.updateTime).toEqual(timestampFromDate(customTime));
  });

  function renderDraft(defaultCreateTime?: Date) {
    const onCommit = vi.fn();
    const state = createInitialState();
    state.timestamps = { createTime: defaultCreateTime, updateTime: defaultCreateTime };
    function Draft() {
      editor = useEditorContext();
      return <DraftTime defaultCreateTime={defaultCreateTime} onCommit={onCommit} />;
    }
    render(
      <EditorProvider initialEditorState={state}>
        <Draft />
      </EditorProvider>,
    );
    fireEvent.click(screen.getByRole("button"));
    return onCommit;
  }

  it("opens Now without fixing the time and discards changes on Escape", async () => {
    const commit = renderDraft();
    const input = screen.getByLabelText("editor.time");
    expect(screen.queryByText("common.last-updated-at")).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: "12:34" } });
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("editor.time")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Now" })).toBeInTheDocument();
    expect(editor.getState().timestamps.createTime).toBeUndefined();
    expect(commit).not.toHaveBeenCalled();
  });

  it("confirms one local timestamp for a new memo, and can restore Now", async () => {
    const commit = renderDraft(new Date(2024, 1, 28));
    const input = screen.getByLabelText("editor.time");
    fireEvent.keyDown(screen.getByRole("button", { pressed: true }), { key: "ArrowRight" });
    fireEvent.change(input, { target: { value: "" } });
    expect(screen.getByRole("button", { name: "editor.set-time" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "09:30" } });
    fireEvent.click(screen.getByRole("button", { name: "editor.set-time" }));
    const time = new Date(2024, 1, 29, 9, 30);
    expect(editor.getState().timestamps).toEqual({ createTime: time, updateTime: time });
    expect(commit).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByLabelText("editor.time")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button"));
    fireEvent.click(screen.getByRole("button", { name: "editor.reset-time" }));
    expect(editor.getState().timestamps).toEqual({ createTime: undefined, updateTime: undefined });
  });
});
