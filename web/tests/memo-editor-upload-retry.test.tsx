import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useMemoSave } from "@/components/MemoEditor/edit/hooks/useMemoSave";
import { DrawingNotSavedError, DrawingSavedError, memoService } from "@/components/MemoEditor/edit/services/memoService";
import type { EditorState } from "@/components/MemoEditor/edit/state";
import { createInitialState } from "@/components/MemoEditor/edit/state/types";
import type { LocalFile } from "@/components/MemoEditor/edit/types/attachment";
import { showErrorToast, toast } from "@/lib/toast";
import { type Attachment, AttachmentSchema } from "@/types/proto/api/attachment_service_pb";
import { type Memo, MemoSchema, Visibility } from "@/types/proto/api/memo_service_pb";
import { clientSaveOperations as ops } from "./helpers/memo-save-operations";

const mocks = vi.hoisted(() => ({
  createMemo: vi.fn(),
  getMemo: vi.fn(),
  updateMemo: vi.fn(),
  uploadAttachment: vi.fn(),
  save: vi.fn(),
  state: undefined as unknown as EditorState,
}));

vi.mock("@/connect", () => ({
  memoServiceClient: { createMemo: mocks.createMemo, getMemo: mocks.getMemo, updateMemo: mocks.updateMemo },
  attachmentServiceClient: { uploadAttachment: mocks.uploadAttachment },
}));

vi.mock("@/lib/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() }, showErrorToast: vi.fn() }));
vi.mock("@/contexts/NewMemoContext", () => ({ useNewMemo: () => ({ markNewMemo: vi.fn() }) }));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));

// The hook test drives a small stand-in for the editor reducer, so that what
// the hook dispatches after a failure is what the next save reads.
vi.mock("@/components/MemoEditor/edit/state", () => ({
  useEditorContext: () => ({
    actions: {
      reset: () => ({ type: "reset" }),
      setLoading: () => ({ type: "noop" }),
      setMetadata: (metadata: Partial<EditorState["metadata"]>) => ({ type: "set-metadata", metadata }),
      setLocalFiles: (localFiles: LocalFile[]) => ({ type: "set-local-files", localFiles }),
      setAttachmentOrder: (attachmentOrder: string[]) => ({ type: "set-attachment-order", attachmentOrder }),
      setTimestamps: () => ({ type: "noop" }),
      setDrawingMemoUpdate: (drawingNeedsMemoUpdate: boolean) => ({ type: "set-drawing-memo-update", drawingNeedsMemoUpdate }),
      setDrawingSaveError: (drawingSaveError: EditorState["drawingSaveError"]) => ({ type: "set-drawing-save-error", drawingSaveError }),
    },
    dispatch: (action: {
      type: string;
      metadata?: Partial<EditorState["metadata"]>;
      localFiles?: LocalFile[];
      attachmentOrder?: string[];
      drawingNeedsMemoUpdate?: boolean;
      drawingSaveError?: EditorState["drawingSaveError"];
    }) => {
      if (action.type === "set-drawing-memo-update")
        mocks.state = { ...mocks.state, drawingNeedsMemoUpdate: action.drawingNeedsMemoUpdate };
      if (action.type === "set-drawing-save-error") mocks.state = { ...mocks.state, drawingSaveError: action.drawingSaveError };
      if (action.type === "set-attachment-order") mocks.state = { ...mocks.state, attachmentOrder: action.attachmentOrder ?? [] };
      if (action.type === "set-metadata") mocks.state = { ...mocks.state, metadata: { ...mocks.state.metadata, ...action.metadata } };
      if (action.type === "set-local-files") mocks.state = { ...mocks.state, localFiles: action.localFiles ?? [] };
    },
    getState: () => mocks.state,
  }),
}));

const localFile = (name: string): LocalFile => ({ file: new File(["data"], name, { type: "text/plain" }), previewUrl: `blob:${name}` });

const editorState = (localFiles: LocalFile[], attachments: Attachment[] = []): EditorState => {
  const state = createInitialState();
  return { ...state, content: "hello", localFiles, metadata: { ...state.metadata, attachments } };
};

const uploadedAttachment = (name: string) => create(AttachmentSchema, { name: `attachments/${name}`, filename: name });

describe("memoService.save", () => {
  beforeEach(() => {
    mocks.createMemo.mockReset();
    mocks.uploadAttachment.mockReset();
    mocks.uploadAttachment.mockImplementation(async (request: { upload: { case: string }; finishWrite?: boolean }) =>
      request.upload.case === "spec"
        ? { uploadId: "u1", committedSize: 0n, maxChunkSize: 1024 }
        : { committedSize: 4n, attachment: uploadedAttachment("a.txt") },
    );
  });

  it("reports each upload before the memo create can fail", async () => {
    mocks.createMemo.mockRejectedValue(new Error("quota exceeded"));
    const file = localFile("a.txt");
    const onFileUploaded = vi.fn();

    await expect(memoService.save(editorState([file]), { onFileUploaded }, ops)).rejects.toThrow("quota exceeded");

    expect(onFileUploaded).toHaveBeenCalledOnce();
    expect(onFileUploaded).toHaveBeenCalledWith(file, expect.objectContaining({ name: "attachments/a.txt" }));
  });
});

describe("useMemoSave after a failed save", () => {
  beforeEach(() => {
    mocks.save.mockReset();
    vi.spyOn(memoService, "save").mockImplementation(mocks.save);
  });

  it("keeps uploaded files on the draft so a retry does not upload them again", async () => {
    const uploaded = localFile("a.txt");
    const pending = localFile("b.txt");
    const attachment = uploadedAttachment("a.txt");
    mocks.state = editorState([uploaded, pending]);
    // The first save uploads one file, then the memo create is refused.
    mocks.save.mockImplementationOnce(async (_state, options) => {
      options.onFileUploaded(uploaded, attachment);
      throw new Error("quota exceeded");
    });
    mocks.save.mockResolvedValueOnce({ hasChanges: true, memoName: "memos/new" });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useMemoSave({ discardDraft: vi.fn() }), { wrapper });

    await act(async () => result.current());

    expect(mocks.state.metadata.attachments).toEqual([attachment]);
    expect(mocks.state.localFiles).toEqual([pending]);

    await act(async () => result.current());

    const retried = mocks.save.mock.calls[1][0] as EditorState;
    expect(retried.localFiles).toEqual([pending]);
    expect(retried.metadata.attachments).toEqual([attachment]);
  });

  it("leaves the draft alone when nothing uploaded", async () => {
    const file = localFile("a.txt");
    mocks.state = editorState([file]);
    mocks.save.mockRejectedValueOnce(new Error("offline"));

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useMemoSave({ discardDraft: vi.fn() }), { wrapper });

    await act(async () => result.current());

    expect(mocks.state.localFiles).toEqual([file]);
    expect(mocks.state.metadata.attachments).toEqual([]);
  });

  it("retains an acknowledged drawing and retries the pending memo update without uploading again", async () => {
    const edit: LocalFile = { ...localFile("drawing.canvas.png"), replaces: "attachments/drawing" };
    const attachment = create(AttachmentSchema, { name: edit.replaces, filename: edit.file.name });
    mocks.state = editorState([edit], [attachment]);
    mocks.save
      .mockImplementationOnce(
        async (_state: EditorState, options: { onFileUploaded: (file: LocalFile, attachment: Attachment) => void }) => {
          options.onFileUploaded(edit, attachment);
          throw new DrawingSavedError(new Error("offline"));
        },
      )
      .mockRejectedValueOnce(new Error("still offline"));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useMemoSave({ memoName: "memos/m", discardDraft: vi.fn() }), { wrapper });
    await act(async () => result.current());
    expect(mocks.state.localFiles).toEqual([]);
    expect(mocks.state.drawingNeedsMemoUpdate).toBe(true);
    expect(mocks.state.drawingSaveError).toBe("editor.drawing.saved-needs-update");
    expect(showErrorToast).toHaveBeenCalledWith("editor.drawing.saved-needs-update");
    await act(async () => result.current());
    const retried = mocks.save.mock.calls[1][0] as EditorState;
    expect(retried.localFiles).toEqual([]);
    expect(retried.metadata.attachments).toEqual([attachment]);
    expect(retried.drawingNeedsMemoUpdate).toBe(true);
  });

  it("says the memo is saved when only an edited drawing failed, and keeps the edit for a retry", async () => {
    const edit: LocalFile = { ...localFile("drawing.canvas.png"), replaces: "attachments/drawing" };
    mocks.state = editorState([edit]);
    mocks.save.mockRejectedValueOnce(new DrawingNotSavedError(new Error("offline")));

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useMemoSave({ memoName: "memos/m", discardDraft: vi.fn() }), { wrapper });

    await act(async () => result.current());

    expect(showErrorToast).toHaveBeenCalledWith("editor.drawing.saved-without-drawing");
    expect(mocks.state.localFiles).toEqual([edit]);
  });

  it("reports a move and clears a settled drawing error when text typed meanwhile keeps the editor open", async () => {
    mocks.state = { ...editorState([]), drawingSaveError: "editor.drawing.saved-without-drawing" };
    mocks.save.mockImplementationOnce(async () => {
      mocks.state = { ...mocks.state, content: "hello there" };
      return { hasChanges: true, memoName: "memos/m", moved: true };
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const onConfirm = vi.fn();
    const { result } = renderHook(() => useMemoSave({ memoName: "memos/m", discardDraft: vi.fn(), onConfirm }), { wrapper });

    await act(async () => result.current());

    expect(onConfirm).not.toHaveBeenCalled();
    expect.soft(toast.add).toHaveBeenCalledWith({ title: "memo.moved", type: "success" });
    expect.soft(mocks.state.drawingSaveError).toBeUndefined();
  });
});

describe("useMemoSave retrying after the memo saved but its drawing did not", () => {
  const drawing = create(AttachmentSchema, { name: "attachments/drawing", filename: "drawing.canvas.png" });
  const opened = create(MemoSchema, { name: "memos/m", content: "hello", visibility: Visibility.PRIVATE, attachments: [drawing] });

  it.each([
    ["the drawing upload fails", false],
    ["the update after the drawing fails", true],
  ])("sends text and audience set back to how they were after %s", async (_, drawingLands) => {
    let server = opened;
    mocks.getMemo.mockImplementation(async () => server);
    mocks.updateMemo.mockImplementation(async ({ memo, updateMask }: { memo: Memo; updateMask: { paths: string[] } }) => {
      if (updateMask.paths.join() === "update_time") throw new Error("offline");
      server = create(MemoSchema, { ...server, content: memo.content, visibility: memo.visibility });
      return server;
    });
    const edited = create(AttachmentSchema, { ...drawing, size: 5n });
    mocks.uploadAttachment.mockImplementation(async (request: { upload: { case: string } }) => {
      if (!drawingLands) throw new Error("offline");
      return request.upload.case === "spec"
        ? { uploadId: "u", committedSize: 0n, maxChunkSize: 1024 }
        : { committedSize: 4n, attachment: edited };
    });
    const edit: LocalFile = { ...localFile("drawing.canvas.png"), replaces: drawing.name };
    const state = editorState([edit], [drawing]);
    mocks.state = { ...state, content: "hello there", metadata: { ...state.metadata, visibility: Visibility.PUBLIC } };

    // The session keeps the memo its saves diff against, as EditSession does.
    let base = opened;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result, rerender } = renderHook(
      () => useMemoSave({ memoName: opened.name, baseMemo: base, onBaseMemoChange: (memo) => (base = memo), discardDraft: vi.fn() }),
      { wrapper },
    );
    await act(async () => result.current());
    expect(server.visibility).toBe(Visibility.PUBLIC);

    // Another tab attaches a file; here the text and audience are set back, and saved again.
    server = create(MemoSchema, { ...server, attachments: [...server.attachments, uploadedAttachment("packing-list.txt")] });
    mocks.state = { ...mocks.state, content: "hello", metadata: { ...mocks.state.metadata, visibility: Visibility.PRIVATE } };
    rerender();
    await act(async () => result.current());

    const [{ memo, updateMask }] = mocks.updateMemo.mock.lastCall as [{ memo: Memo; updateMask: { paths: string[] } }];
    expect(updateMask.paths).toEqual(expect.arrayContaining(["content", "visibility"]));
    expect(updateMask.paths).not.toContain("attachments");
    expect(memo.content).toBe("hello");
    expect(memo.visibility).toBe(Visibility.PRIVATE);
  });
});
