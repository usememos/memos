import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren, RefObject } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { useAutoSave } from "@/components/MemoEditor/edit/hooks/useAutoSave";
import { useInlineImageUpload } from "@/components/MemoEditor/edit/hooks/useInlineImageUpload";
import { cacheService, uploadService } from "@/components/MemoEditor/edit/services";
import { EditorProvider, useEditorContext } from "@/components/MemoEditor/edit/state";
import type { LocalFile } from "@/components/MemoEditor/edit/types/attachment";
import type { EditorController } from "@/components/MemoEditor/edit/types/editorController";
import type { UploadAnchorDescriptor } from "@/components/MemoEditor/edit/uploadAnchors";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";

vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));
vi.mock("@/lib/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() }, showErrorToast: vi.fn() }));

const wrapper = ({ children }: PropsWithChildren) => <EditorProvider>{children}</EditorProvider>;

const localImage = (filename: string): LocalFile => ({
  file: new File([filename], filename, { type: "image/png" }),
  previewUrl: `blob:${filename}`,
  origin: "upload",
});

const remoteImage = (uid: string, filename: string) =>
  create(AttachmentSchema, {
    name: `attachments/${uid}`,
    filename,
    type: "image/png",
  });

const makeController = () => {
  const descriptors: UploadAnchorDescriptor[] = [];
  const controller = {
    createUploadAnchor: vi.fn((descriptor: UploadAnchorDescriptor) => descriptors.push(descriptor)),
    updateUploadAnchor: vi.fn((descriptor: UploadAnchorDescriptor) => descriptors.push(descriptor)),
    resolveUploadAnchor: vi.fn(),
    cancelUploadAnchor: vi.fn(),
    insertMarkdown: vi.fn(),
  } as unknown as EditorController;
  return { controller, descriptors };
};

describe("useInlineImageUpload", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  test("inserts multiple uploaded images once and in selection order", async () => {
    const first = remoteImage("first", "first.png");
    const second = remoteImage("second", "second.png");
    vi.spyOn(uploadService, "uploadFile").mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const { controller } = makeController();
    const editorRef = { current: controller } as RefObject<EditorController>;
    const { result } = renderHook(() => useInlineImageUpload(editorRef), { wrapper });

    const position = { blockId: "b1", offset: 7 };
    act(() => result.current.insertLocalImages([localImage("first.png"), localImage("second.png")], position));

    await waitFor(() => expect(controller.resolveUploadAnchor).toHaveBeenCalledTimes(1));
    expect(controller.createUploadAnchor).toHaveBeenCalledWith(expect.any(Object), position);
    expect(controller.resolveUploadAnchor).toHaveBeenCalledWith(
      expect.any(String),
      "![first](/file/attachments/first)\n\n![second](/file/attachments/second)",
    );
  });

  test("inserts a TIFF stored as a JPEG and keeps one stored as a TIFF in the attachment list", async () => {
    const photo = create(AttachmentSchema, { name: "attachments/photo", filename: "photo.tif", type: "image/jpeg" });
    const scan = create(AttachmentSchema, { name: "attachments/scan", filename: "scan.tif", type: "image/tiff" });
    vi.spyOn(uploadService, "uploadFile").mockResolvedValueOnce(photo).mockResolvedValueOnce(scan);
    const { controller } = makeController();
    const editorRef = { current: controller } as RefObject<EditorController>;
    const { result } = renderHook(() => ({ upload: useInlineImageUpload(editorRef), editor: useEditorContext() }), { wrapper });
    const localTIFF = (name: string): LocalFile => ({ ...localImage(name), file: new File([name], name, { type: "image/tiff" }) });

    act(() => result.current.upload.insertLocalImages([localTIFF("photo.tif"), localTIFF("scan.tif")]));

    await waitFor(() => expect(controller.resolveUploadAnchor).toHaveBeenCalledTimes(1));
    expect(controller.resolveUploadAnchor).toHaveBeenCalledWith(expect.any(String), "![photo](/file/attachments/photo)");
    expect(result.current.editor.getState().metadata.attachments).toEqual([photo, scan]);
  });

  test("places an image that waits for the server, but not a TIFF", async () => {
    vi.spyOn(uploadService, "uploadFile").mockRejectedValue(new ConnectError("offline", Code.Unavailable));
    const { controller } = makeController();
    const editorRef = { current: controller } as RefObject<EditorController>;
    const { result } = renderHook(() => ({ upload: useInlineImageUpload(editorRef), editor: useEditorContext() }), { wrapper });
    const tiff: LocalFile = { ...localImage("scan.tif"), file: new File(["scan"], "scan.tif", { type: "image/tiff" }) };

    act(() => result.current.upload.insertLocalImages([localImage("photo.png"), tiff]));

    await waitFor(() => expect(controller.resolveUploadAnchor).toHaveBeenCalledTimes(1));
    const [photo, scan] = result.current.editor.getState().localFiles;
    expect(scan?.file.name).toBe("scan.tif");
    expect(controller.resolveUploadAnchor).toHaveBeenCalledWith(expect.any(String), `![photo](/file/attachments/${photo?.attachmentId})`);
  });

  test("passes the ingested local file, with its media metadata, straight to uploads", async () => {
    const upload = vi.spyOn(uploadService, "uploadFile").mockResolvedValue(remoteImage("first", "first.png"));
    const { controller } = makeController();
    const editorRef = { current: controller } as RefObject<EditorController>;
    const { result } = renderHook(() => useInlineImageUpload(editorRef), { wrapper });
    const localFile: LocalFile = { ...localImage("first.png"), mediaMetadata: Promise.resolve(undefined) };

    act(() => result.current.insertLocalImages([localFile]));

    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(upload).toHaveBeenCalledWith(localFile);
  });

  test("includes a pending image in the draft until its upload lands", async () => {
    const image = localImage("slow.png");
    const attachment = remoteImage("slow", "slow.png");
    const upload = Promise.withResolvers<typeof attachment>();
    vi.spyOn(uploadService, "uploadFile").mockReturnValue(upload.promise);
    const save = vi.spyOn(cacheService, "saveNow").mockImplementation(() => {});
    const { controller } = makeController();
    const editorRef = { current: controller } as RefObject<EditorController>;
    const { result } = renderHook(
      () => {
        useAutoSave("draft");
        return useInlineImageUpload(editorRef);
      },
      { wrapper },
    );
    act(() => result.current.insertLocalImages([image]));
    expect(save).toHaveBeenLastCalledWith("draft", expect.objectContaining({ localFiles: [image] }));
    await act(async () => upload.resolve(attachment));
    expect(save).toHaveBeenLastCalledWith("draft", expect.objectContaining({ localFiles: [], attachments: [attachment] }));
  });

  test("retries only failed files and preserves their original placement", async () => {
    const first = remoteImage("first", "first.png");
    const second = remoteImage("second", "second.png");
    const upload = vi
      .spyOn(uploadService, "uploadFile")
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(second);
    const { controller, descriptors } = makeController();
    const editorRef = { current: controller } as RefObject<EditorController>;
    const { result } = renderHook(() => useInlineImageUpload(editorRef), { wrapper });
    const files = [localImage("first.png"), localImage("second.png")];

    act(() => result.current.insertLocalImages(files));
    await waitFor(() => expect(descriptors.at(-1)?.status).toBe("failed"));
    expect(controller.resolveUploadAnchor).not.toHaveBeenCalled();

    act(() => descriptors.at(-1)?.onRetry?.());
    await waitFor(() => expect(controller.resolveUploadAnchor).toHaveBeenCalledTimes(1));

    expect(upload).toHaveBeenCalledTimes(3);
    expect(upload.mock.calls.map(([file]) => file.file.name)).toEqual(["first.png", "second.png", "second.png"]);
    expect(controller.resolveUploadAnchor).toHaveBeenCalledWith(
      expect.any(String),
      "![first](/file/attachments/first)\n\n![second](/file/attachments/second)",
    );
  });

  test("does not start local or remote insertion while a save is in progress", () => {
    const upload = vi.spyOn(uploadService, "uploadFile");
    const { controller } = makeController();
    const editorRef = { current: controller } as RefObject<EditorController>;
    const { result } = renderHook(
      () => {
        const inlineUpload = useInlineImageUpload(editorRef);
        const editor = useEditorContext();
        return { inlineUpload, editor };
      },
      { wrapper },
    );

    act(() => result.current.editor.dispatch(result.current.editor.actions.setLoading("saving", true)));
    act(() => {
      result.current.inlineUpload.insertLocalImages([localImage("late.png")]);
      result.current.inlineUpload.insertRemoteImages([remoteImage("late", "late.png")]);
    });

    expect(upload).not.toHaveBeenCalled();
    expect(controller.createUploadAnchor).not.toHaveBeenCalled();
    expect(controller.insertMarkdown).not.toHaveBeenCalled();
  });
});
