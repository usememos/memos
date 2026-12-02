import { create } from "@bufbuild/protobuf";
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useDrawing } from "@/components/MemoEditor/edit/hooks/useDrawing";
import { EditorProvider, useEditorContext } from "@/components/MemoEditor/edit/state";
import type { LocalFile } from "@/components/MemoEditor/edit/types/attachment";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";

const drawingFile = vi.hoisted(() => ({ hasScene: true }));

vi.mock("@/components/DrawingSheet", () => ({
  readDrawing: async () =>
    drawingFile.hasScene
      ? { scene: { elements: [], files: {}, appState: { viewBackgroundColor: "#ffffff", handDrawn: false } } }
      : { background: new Blob() },
  fetchDrawingFile: async () => new Blob(),
}));

vi.mock("@/hooks/useCurrentUser", () => ({ default: () => undefined }));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));

type DrawingApi = ReturnType<typeof useDrawing>;
let drawing: DrawingApi;
let api: ReturnType<typeof useEditorContext>;

function Probe() {
  const context = useEditorContext();
  drawing = useDrawing((file) => ({ file, previewUrl: `blob:${file.name}` }));
  api = context;
  return null;
}

const renderProbe = () =>
  render(
    <EditorProvider>
      <Probe />
    </EditorProvider>,
  );

const attachment = (name: string) => create(AttachmentSchema, { name, creator: "users/me", filename: "drawing.canvas.png" });

describe("useDrawing adoption", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    drawingFile.hasScene = true;
  });

  it("follows a local target that a save adopted, instead of losing it", async () => {
    renderProbe();
    const localFile: LocalFile = {
      file: new File(["image"], "drawing.canvas.png", { type: "image/png" }),
      previewUrl: "blob:drawing.canvas.png",
    };
    act(() => api.dispatch(api.actions.addLocalFile(localFile)));
    await act(async () => {
      await drawing.openExisting({ kind: "local", localFile });
    });
    expect(drawing.session?.target).toEqual({ kind: "local", previewUrl: "blob:drawing.canvas.png" });

    const adopted = attachment("attachments/adopted");
    act(() => {
      drawing.adoptFiles(new Map([[localFile.previewUrl, adopted]]), { canReplace: false });
    });
    // The save moved the file onto the memo; the sheet must follow it.
    act(() => {
      api.dispatch(api.actions.setLocalFiles([]));
      api.dispatch(api.actions.setMetadata({ attachments: [adopted] }));
      api.dispatch(api.actions.setAttachmentOrder([adopted.name]));
    });
    expect(drawing.session?.target).toEqual({ kind: "attachment", name: "attachments/adopted", canReplace: false });

    expect(() => act(() => drawing.done(new File(["markup"], "markup.canvas.png", { type: "image/png" })))).not.toThrow();
    expect(api.getState().localFiles.map((file) => file.previewUrl)).toEqual(["blob:markup.canvas.png"]);
  });

  it("follows an ordinary image opened for annotation when a save adopts it", async () => {
    drawingFile.hasScene = false;
    renderProbe();
    const localFile: LocalFile = {
      file: new File(["image"], "photo.png", { type: "image/png" }),
      previewUrl: "blob:photo.png",
    };
    act(() => api.dispatch(api.actions.addLocalFile(localFile)));
    await act(async () => {
      await drawing.openExisting({ kind: "local", localFile });
    });
    expect(drawing.session?.target).toEqual({ kind: "new", after: "blob:photo.png" });

    const adopted = attachment("attachments/photo");
    act(() => {
      drawing.adoptFiles(new Map([[localFile.previewUrl, adopted]]), { canReplace: false });
      api.dispatch(api.actions.setLocalFiles([]));
      api.dispatch(api.actions.setMetadata({ attachments: [adopted] }));
      api.dispatch(api.actions.setAttachmentOrder([adopted.name]));
    });
    expect(drawing.session?.target).toEqual({ kind: "new", after: "attachments/photo" });

    expect(() => act(() => drawing.done(new File(["markup"], "markup.png", { type: "image/png" })))).not.toThrow();
    expect(api.getState().localFiles.map((file) => file.previewUrl)).toEqual(["blob:markup.png"]);
  });

  it("replaces an uploaded target the save adopted", async () => {
    renderProbe();
    const localFile: LocalFile = {
      file: new File(["image"], "drawing.canvas.png", { type: "image/png" }),
      previewUrl: "blob:drawing.canvas.png",
    };
    act(() => api.dispatch(api.actions.addLocalFile(localFile)));
    await act(async () => {
      await drawing.openExisting({ kind: "local", localFile });
    });

    const adopted = attachment("attachments/uploaded");
    act(() => {
      drawing.adoptFiles(new Map([[localFile.previewUrl, adopted]]), { canReplace: true });
      api.dispatch(api.actions.setLocalFiles([]));
      api.dispatch(api.actions.setMetadata({ attachments: [adopted] }));
      api.dispatch(api.actions.setAttachmentOrder([adopted.name]));
    });

    act(() => drawing.done(new File(["markup"], "markup.canvas.png", { type: "image/png" })));

    const [markup] = api.getState().localFiles;
    expect(markup.replaces).toBe("attachments/uploaded");
  });
});
