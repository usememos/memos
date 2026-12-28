import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoEditor, preloadMemoEditing } from "@/components/MemoEditor";
import { transcriptionService } from "@/components/MemoEditor/edit/services";
import { memoKeys } from "@/hooks/useMemoQueries";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";
import { MemoSchema, Visibility } from "@/types/proto/api/memo_service_pb";

vi.mock("@/hooks/useUserQueries", () => ({
  useTagCounts: () => ({ data: {} }),
  useUsersByUsernames: () => ({ data: undefined }),
  useUpdateUserEditorSetting: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => ({ name: "users/1" }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ userGeneralSetting: {} }) }));
vi.mock("@/contexts/InstanceContext", () => ({
  useInstance: () => ({
    // The editor learns only that transcription is ready, never how it is configured.
    profile: { aiFeatures: { transcription: true } },
  }),
}));
vi.mock("@/contexts/NewMemoContext", () => ({ useNewMemo: () => ({ markNewMemo: vi.fn() }) }));
const clients = vi.hoisted(() => ({ getMemo: vi.fn(), updateMemo: vi.fn(), listMemoAttachments: vi.fn() }));
vi.mock("@/connect", () => ({ attachmentServiceClient: {}, memoServiceClient: clients, userServiceClient: {} }));
// jsdom has no AudioContext to measure the recording's volume with.
vi.mock("@/components/MemoEditor/edit/hooks/useAudioWaveform", () => ({ useAudioWaveform: () => [] }));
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

describe("existing memo audio transcription", () => {
  it.each(["button", "shortcut"])("blocks save during transcription and saves the transcript immediately via %s", async (submit) => {
    const attachment = create(AttachmentSchema, { name: "attachments/voice", filename: "voice.wav", type: "audio/wav" });
    const memo = create(MemoSchema, {
      name: `memos/meeting-${submit}`,
      creator: "users/1",
      content: "Original meeting note",
      visibility: Visibility.PRIVATE,
      attachments: [attachment],
    });
    clients.getMemo.mockResolvedValue(memo);
    clients.updateMemo.mockImplementation(async ({ memo: update }) => create(MemoSchema, { ...memo, ...update }));
    const pending = Promise.withResolvers<string>();
    vi.spyOn(transcriptionService, "transcribeAttachment").mockReturnValue(pending.promise);
    // The card edits a memo a query already holds; the save still fetches the server's copy to diff.
    const client = new QueryClient();
    client.setQueryData(memoKeys.detail(memo.name), memo);
    render(
      <QueryClientProvider client={client}>
        <MemoEditor mode="edit" name={memo.name} />
      </QueryClientProvider>,
    );
    const editor = await screen.findByRole("textbox");
    await waitFor(() => expect(editor.textContent).toBe(memo.content));
    fireEvent.click(screen.getByRole("button", { name: "Transcribe" }));
    // Blocked Save stays focusable so its tooltip can say why, so it is aria-disabled rather than disabled.
    expect(screen.getByRole("button", { name: "Update" })).toHaveAttribute("aria-disabled", "true");
    // Save before the editor can deliver its next animation-frame change notification.
    const frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    await act(async () => {
      pending.resolve("Recognized meeting discussion");
      await pending.promise;
    });
    await waitFor(() => expect(editor.textContent).toContain("Recognized meeting discussion"));
    expect(editor.textContent).toContain(memo.content);
    expect(screen.getByText("voice.wav")).toBeInTheDocument();
    expect(clients.updateMemo).not.toHaveBeenCalled();
    if (submit === "button") fireEvent.click(screen.getByRole("button", { name: "Update" }));
    else fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
    frame.mockRestore();
    await waitFor(() => expect(clients.updateMemo).toHaveBeenCalledOnce());
    const request = clients.updateMemo.mock.calls[0][0];
    expect(request.memo.content).toContain("Recognized meeting discussion");
    expect(request.memo.content).toContain(memo.content);
    expect(request.updateMask.paths).not.toContain("attachments");
  });
});

class FakeMediaRecorder extends EventTarget {
  static isTypeSupported = () => true;
  state = "inactive";
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.dispatchEvent(Object.assign(new Event("dataavailable"), { data: new Blob(["voice"]) }));
    this.dispatchEvent(new Event("stop"));
  }
}

describe("a host of the editor during a voice recording", () => {
  beforeEach(() => {
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    const stream = { getTracks: () => [{ stop: vi.fn() }] };
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => stream } });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  const startRecording = async (onSavingChange: (saving: boolean) => void) => {
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoEditor draft={{ scope: "recording" }} onSavingChange={onSavingChange} onCancel={() => unmount()} />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Add" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Record audio" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Stop recording" })).toBeEnabled());
  };

  it("stays open until the recording is in the draft", async () => {
    const onSavingChange = vi.fn();
    await startRecording(onSavingChange);
    expect(onSavingChange).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    await waitFor(() => expect(onSavingChange).toHaveBeenLastCalledWith(false));
    expect(screen.getByText(/voice-note|Audio recording/)).toBeInTheDocument();
  });

  it("may close again when the editor is cancelled during the recording", async () => {
    const onSavingChange = vi.fn();
    await startRecording(onSavingChange);

    // The recorder's own Cancel comes first, the editor's last.
    fireEvent.click(screen.getAllByRole("button", { name: "Cancel" }).at(-1)!);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(onSavingChange).toHaveBeenLastCalledWith(false);
  });

  it("stays open until the recording is transcribed", async () => {
    const pending = Promise.withResolvers<string>();
    vi.spyOn(transcriptionService, "transcribeFile").mockReturnValue(pending.promise);
    const onSavingChange = vi.fn();
    await startRecording(onSavingChange);

    fireEvent.click(screen.getByRole("button", { name: "Transcribe" }));
    await waitFor(() => expect(transcriptionService.transcribeFile).toHaveBeenCalledOnce());
    expect(onSavingChange).toHaveBeenLastCalledWith(true);

    pending.resolve("Buy milk");
    await waitFor(() => expect(onSavingChange).toHaveBeenLastCalledWith(false));
    expect(screen.getByRole("textbox")).toHaveTextContent("Buy milk");
  });
});
