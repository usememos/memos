import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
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
vi.mock("@/components/MemoEditor/view/MemoContentView", () => ({ MemoContentView: () => null }));
const clients = vi.hoisted(() => ({
  getMemo: vi.fn(),
  updateMemo: vi.fn(),
  listMemoAttachments: vi.fn(),
  acquireMemoEditLock: vi.fn(),
  releaseMemoEditLock: vi.fn(),
}));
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

// The editing session loads lazily; loaded once, it renders without suspending.
beforeAll(() => preloadMemoEditing());

describe("existing memo audio transcription", () => {
  it("blocks save while transcribing, inserts into the editable draft and retains the original attachment on save", async () => {
    const attachment = create(AttachmentSchema, { name: "attachments/voice", filename: "voice.wav", type: "audio/wav" });
    const memo = create(MemoSchema, {
      name: "memos/meeting",
      creator: "users/1",
      content: "Original meeting note",
      visibility: Visibility.PRIVATE,
      attachments: [attachment],
    });
    clients.getMemo.mockResolvedValue(memo);
    clients.acquireMemoEditLock.mockResolvedValue({ expiresInSeconds: 90 });
    clients.releaseMemoEditLock.mockResolvedValue({});
    clients.updateMemo.mockImplementation(async ({ memo: update }) => create(MemoSchema, { ...memo, ...update }));
    const pending = Promise.withResolvers<string>();
    vi.spyOn(transcriptionService, "transcribeAttachment").mockReturnValue(pending.promise);
    // The card edits a memo a query already holds; the save still fetches the server's copy to diff.
    const client = new QueryClient();
    client.setQueryData(memoKeys.detail(memo.name), memo);
    const { container } = render(
      <QueryClientProvider client={client}>
        <MemoEditor mode="edit" name={memo.name} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(container.querySelector(".memo-editor-root")?.textContent).toBe(memo.content));
    fireEvent.click(screen.getByRole("button", { name: "Transcribe" }));
    // Blocked Save stays focusable so its tooltip can say why, so it is aria-disabled rather than disabled.
    expect(screen.getByRole("button", { name: "Update" })).toHaveAttribute("aria-disabled", "true");
    await act(async () => {
      pending.resolve("Recognized meeting discussion");
      await pending.promise;
    });
    await waitFor(() => expect(container.querySelector(".memo-editor-root")?.textContent).toContain("Recognized meeting discussion"));
    expect(container.querySelector(".memo-editor-root")?.textContent).toContain(memo.content);
    expect(screen.getByText("voice.wav")).toBeInTheDocument();
    expect(clients.updateMemo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await waitFor(() => expect(clients.updateMemo).toHaveBeenCalledOnce());
    const request = clients.updateMemo.mock.calls[0][0];
    expect(request.memo.content).toContain("Recognized meeting discussion");
    expect(request.memo.content).toContain(memo.content);
    expect(request.updateMask.paths).not.toContain("attachments");
    expect(request.editSessionId).toBe(clients.acquireMemoEditLock.mock.calls[0][0].sessionId);
  });
});
