import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render as renderUI, screen, waitFor } from "@testing-library/react";
import { insertSceneChunk, type Scene } from "@usememos/canvas";
import { forwardRef, type ReactElement, type ReactNode, useImperativeHandle } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import DrawingViewer, { type DrawingViewerProps } from "@/components/DrawingSheet/DrawingViewer";
import { AttachmentGallery } from "@/components/MemoMetadata/Attachment/AttachmentListView";
import { type Attachment, AttachmentSchema } from "@/types/proto/api/attachment_service_pb";
import { MemoSchema } from "@/types/proto/api/memo_service_pb";
import { User_Role, UserSchema } from "@/types/proto/api/user_service_pb";

const mocks = vi.hoisted(() => ({
  canvasProps: [] as Array<{ readOnly?: boolean; initialScene?: { elements: unknown[] } }>,
  uploadFile: vi.fn(),
  updateMemo: vi.fn(),
  getMemo: vi.fn(),
  acquireMemoEditLock: vi.fn(),
  releaseMemoEditLock: vi.fn(),
  currentUser: undefined as unknown,
}));

const handle = {
  setTool: vi.fn(),
  setReadOnly: vi.fn(),
  getScene: vi.fn(),
  setScene: vi.fn(),
  setStyle: vi.fn(),
  focus: vi.fn(),
  zoomToFit: vi.fn(),
  zoomTo: vi.fn(),
  getViewport: () => ({ zoom: 1, scrollX: 0, scrollY: 0 }),
  canUndo: vi.fn(() => false),
  canRedo: () => false,
  isDirty: vi.fn(),
  markSaved: vi.fn(),
  insertImage: vi.fn(),
  exportPng: vi.fn(),
};

vi.mock("@usememos/canvas/react", () => ({
  Canvas: forwardRef((props: { ariaLabel?: string; readOnly?: boolean; initialScene?: { elements: unknown[] } }, ref) => {
    mocks.canvasProps.push(props);
    useImperativeHandle(ref, () => handle, []);
    return <div role="img" aria-label={props.ariaLabel} />;
  }),
}));
vi.mock("@/components/MemoEditor/edit/services/uploadService", () => ({ uploadService: { uploadFile: mocks.uploadFile } }));
vi.mock("@/hooks/useMemoQueries", () => ({
  memoKeys: { detail: (name: string) => ["memos", "detail", name] },
  useUpdateMemo: () => ({ mutateAsync: mocks.updateMemo }),
}));
vi.mock("@/connect", () => ({
  memoServiceClient: {
    getMemo: mocks.getMemo,
    acquireMemoEditLock: mocks.acquireMemoEditLock,
    releaseMemoEditLock: mocks.releaseMemoEditLock,
  },
}));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => mocks.currentUser }));
vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));

const fixturePng = new Uint8Array(readFileSync(resolve(__dirname, "fixtures/canvas/v1.canvas.png")));
const plainImage = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=="),
  (character) => character.charCodeAt(0),
);
const scene = {
  type: "memos-canvas",
  version: 1,
  elements: [
    {
      id: "r1",
      type: "rectangle",
      x: 0,
      y: 0,
      width: 80,
      height: 40,
      angle: 0,
      strokeColor: "#1a1a1a",
      backgroundColor: "transparent",
      strokeWidth: 2,
      opacity: 100,
      roundness: 8,
      isDeleted: false,
      groupIds: [],
      boundElements: [],
      seed: 1,
      locked: false,
    },
  ],
  files: {},
  appState: { viewBackgroundColor: "#fbfaf7", zoom: 1, scrollX: 0, scrollY: 0, handDrawn: false },
} as unknown as Scene;

const author = create(UserSchema, { name: "users/author", role: User_Role.USER });
const drawing = create(AttachmentSchema, {
  name: "attachments/d1",
  creator: author.name,
  filename: "drawing-20261106-101500.canvas.png",
  type: "image/png",
});
const memo = create(MemoSchema, { name: "memos/m1", creator: author.name, attachments: [drawing] });
const withScene = async (value = scene) => new Uint8Array(await insertSceneChunk(fixturePng, value));

function sceneAt(x: number) {
  const edited = structuredClone(scene);
  edited.elements[0].x = x;
  return edited;
}

function render(ui: ReactElement) {
  const client = new QueryClient();
  return renderUI(ui, {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
}

function renderDrawing(overrides: Partial<DrawingViewerProps> = {}) {
  return render(<DrawingViewer attachment={drawing} memo={memo} canEdit onClose={vi.fn()} onNoScene={vi.fn()} {...overrides} />);
}

/** Edit stays disabled until the drawing's scene has loaded. */
const startEditing = async () => {
  const edit = await screen.findByRole("button", { name: "common.edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  fireEvent.click(edit);
  await screen.findByRole("button", { name: /^(common\.save|editor\.drawing\.save-copy)$/ });
};

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
  });
});

beforeEach(async () => {
  handle.canUndo.mockReturnValue(false);
  handle.isDirty.mockReturnValue(true);
  mocks.canvasProps.length = 0;
  mocks.currentUser = author;
  mocks.getMemo.mockResolvedValue(memo);
  mocks.acquireMemoEditLock.mockResolvedValue({ expiresInSeconds: 90 });
  mocks.releaseMemoEditLock.mockResolvedValue({});
  handle.getScene.mockReturnValue(scene);
  const bytes = await withScene();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(bytes)),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DrawingViewer", () => {
  it("returns focus to the canvas when Edit is no longer available", async () => {
    const props = { attachment: drawing, memo, canEdit: true, onClose: vi.fn(), onNoScene: vi.fn() };
    const { rerender } = render(<DrawingViewer {...props} />);
    await startEditing();
    handle.focus.mockClear();
    rerender(<DrawingViewer {...props} canEdit={false} />);
    fireEvent.click(screen.getByRole("button", { name: "common.close" }));
    fireEvent.click(await screen.findByRole("button", { name: "editor.drawing.discard" }));
    await waitFor(() => expect(mocks.canvasProps.at(-1)?.readOnly).toBe(true));
    expect(screen.queryByRole("button", { name: "common.edit" })).not.toBeInTheDocument();
    expect(handle.focus).toHaveBeenCalledOnce();
  });

  it("refreshes available history when entering edit on the retained canvas", async () => {
    render(<DrawingViewer attachment={drawing} memo={memo} canEdit onClose={vi.fn()} onNoScene={vi.fn()} />);
    handle.canUndo.mockReturnValue(true);
    await startEditing();
    await waitFor(() => expect(screen.getByRole("button", { name: "editor.drawing.undo" })).toBeEnabled());
  });

  it.each(["replacement", "copy"])("returns to the accepted scene after abandoning a failed %s update", async (kind) => {
    const source = create(AttachmentSchema, { ...drawing, creator: kind === "replacement" ? author.name : "users/other" });
    const current = create(MemoSchema, { ...memo, attachments: [source] });
    const edited = sceneAt(30);
    handle.exportPng.mockResolvedValue(new Blob([await withScene(edited)], { type: "image/png" }));
    mocks.getMemo.mockResolvedValue(current);
    mocks.uploadFile.mockResolvedValue(kind === "replacement" ? source : create(AttachmentSchema, { name: "attachments/copy" }));
    mocks.updateMemo.mockRejectedValueOnce(new Error("offline"));
    renderDrawing({ attachment: source, memo: current });
    await startEditing();
    const save = screen.getByRole("button", { name: kind === "replacement" ? "common.save" : "editor.drawing.save-copy" });
    fireEvent.click(save);
    await waitFor(() => expect(mocks.updateMemo).toHaveBeenCalledOnce());
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "common.close" }));
    fireEvent.click(await screen.findByRole("button", { name: "editor.drawing.discard" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "common.edit" })).toHaveFocus());
    expect(handle.setScene).toHaveBeenCalledWith(kind === "replacement" ? edited : scene);
    expect(mocks.canvasProps.at(-1)?.readOnly).toBe(true);
  });

  it("keeps the same canvas and restores the accepted drawing when an edit is discarded", async () => {
    const onClose = vi.fn();
    render(<DrawingViewer attachment={drawing} memo={memo} canEdit onClose={onClose} onNoScene={vi.fn()} />);
    await startEditing();
    const surface = screen.getByRole("img");
    expect(handle.focus).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "common.close" }));
    fireEvent.click(await screen.findByRole("button", { name: "editor.drawing.discard" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "common.edit" })).toHaveFocus());
    expect(screen.getByRole("img")).toBe(surface);
    expect(handle.setScene).toHaveBeenCalledWith(scene);
    expect(onClose).not.toHaveBeenCalled();
    handle.isDirty.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "common.close" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("shows the drawing read-only, with zoom navigation and Edit for the author", async () => {
    render(<DrawingViewer attachment={drawing} memo={memo} canEdit onClose={vi.fn()} onNoScene={vi.fn()} />);

    await waitFor(() => expect(mocks.canvasProps.at(-1)?.initialScene?.elements).toHaveLength(1));
    expect(mocks.canvasProps.at(-1)?.readOnly).toBe(true);
    expect(screen.getByRole("button", { name: "editor.drawing.zoom 100%" })).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "common.edit" })).toBeEnabled();
  });

  it("offers no Edit to someone who cannot change the memo", async () => {
    render(<DrawingViewer attachment={drawing} memo={memo} canEdit={false} onClose={vi.fn()} onNoScene={vi.fn()} />);

    await waitFor(() => expect(mocks.canvasProps.at(-1)?.readOnly).toBe(true));
    expect(screen.queryByRole("button", { name: "common.edit" })).not.toBeInTheDocument();
  });

  it("hands a file without a scene back to the image viewer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(fixturePng.slice(0, 33))),
    );
    const onNoScene = vi.fn();
    render(<DrawingViewer attachment={drawing} memo={memo} canEdit onClose={vi.fn()} onNoScene={onNoScene} />);

    await waitFor(() => expect(onNoScene).toHaveBeenCalled());
  });

  it("checks the server's scene before replacing a cached drawing", async () => {
    const cached = await withScene();
    const changed = structuredClone(scene);
    changed.elements[0].x += 10;
    const latest = await withScene(changed);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (_url: string, init: RequestInit) =>
          new Response(init.cache === "no-store" && new Headers(init.headers).get("Cache-Control") === "no-store" ? latest : cached),
      ),
    );
    handle.exportPng.mockResolvedValue(new Blob([cached], { type: "image/png" }));
    render(<DrawingViewer attachment={drawing} memo={memo} canEdit onClose={vi.fn()} onNoScene={vi.fn()} />);

    await startEditing();
    fireEvent.click(await screen.findByRole("button", { name: "common.save" }));
    expect(await screen.findByRole("button", { name: "editor.drawing.save-copy" })).toBeInTheDocument();
    expect(mocks.uploadFile).not.toHaveBeenCalled();
  });

  it("stops a pending save when the viewer unmounts", async () => {
    handle.exportPng.mockResolvedValue(new Blob([await withScene()], { type: "image/png" }));
    const { unmount } = renderDrawing();
    await startEditing();

    const currentMemo = Promise.withResolvers<typeof memo>();
    mocks.getMemo.mockClear();
    mocks.getMemo.mockReturnValueOnce(currentMemo.promise);
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(mocks.getMemo).toHaveBeenCalledOnce());
    unmount();
    await act(async () => currentMemo.resolve(memo));
    expect(mocks.uploadFile).not.toHaveBeenCalled();
  });

  it.each(["replacement", "copy"])("keeps the canvas pending when a %s save resolves after lock loss", async (kind) => {
    const source = create(AttachmentSchema, { ...drawing, creator: kind === "replacement" ? author.name : "users/other" });
    const current = create(MemoSchema, { ...memo, attachments: [source] });
    const edited = sceneAt(30);
    const update = Promise.withResolvers();
    handle.exportPng.mockResolvedValue(new Blob([await withScene(edited)], { type: "image/png" }));
    mocks.getMemo.mockResolvedValue(current);
    mocks.uploadFile.mockResolvedValue(kind === "replacement" ? source : create(AttachmentSchema, { name: "attachments/copy" }));
    mocks.updateMemo.mockReturnValueOnce(update.promise);
    renderDrawing({ attachment: source, memo: current });

    await startEditing();
    fireEvent.click(screen.getByRole("button", { name: kind === "replacement" ? "common.save" : "editor.drawing.save-copy" }));
    await waitFor(() => expect(mocks.updateMemo).toHaveBeenCalledOnce());
    act(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    mocks.acquireMemoEditLock.mockRejectedValueOnce(new ConnectError("The edit lock expired.", Code.Aborted));
    await act(async () => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await act(async () => update.resolve(current));

    expect(handle.markSaved).not.toHaveBeenCalled();
    expect(mocks.canvasProps.at(-1)?.initialScene).toEqual(scene);
    expect(mocks.canvasProps.at(-1)?.readOnly).toBe(true);

    // Discard must still know which bytes the server accepted if the refresh fails.
    const fetchFile = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchFile);
    handle.isDirty.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "common.close" }));
    fireEvent.click(await screen.findByRole("button", { name: "editor.drawing.discard" }));
    await waitFor(() => expect(handle.setScene).toHaveBeenCalledWith(kind === "replacement" ? edited : scene));
    if (kind === "replacement") {
      expect(fetchFile).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ cache: "no-store" }));
    } else {
      expect(fetchFile).not.toHaveBeenCalled();
    }
  });

  it.each(["same session", "new session", "failed refresh"])("discards a conflicted drawing (%s)", async (outcome) => {
    const snapshot = sceneAt(10);
    const newer = sceneAt(20);
    let storedBytes = await withScene();
    const fetchFile = vi.fn<typeof fetch>(async () => new Response(storedBytes));
    vi.stubGlobal("fetch", fetchFile);
    handle.exportPng.mockResolvedValue(new Blob([storedBytes], { type: "image/png" }));
    renderDrawing();

    await startEditing();
    storedBytes = await withScene(snapshot);
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await screen.findByRole("button", { name: "editor.drawing.save-copy" });

    if (outcome !== "same session") {
      act(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
      mocks.acquireMemoEditLock.mockRejectedValueOnce(new ConnectError("The edit lock expired.", Code.Aborted));
      await act(async () => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
      storedBytes = await withScene(newer);
      await startEditing();
    }

    fetchFile.mockClear();
    if (outcome === "failed refresh") fetchFile.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    fireEvent.click(screen.getByRole("button", { name: "common.close" }));
    fireEvent.click(await screen.findByRole("button", { name: "editor.drawing.discard" }));
    await waitFor(() => expect(handle.setScene).toHaveBeenCalledWith(outcome === "new session" ? newer : snapshot));
    if (outcome === "same session") {
      expect(fetchFile).not.toHaveBeenCalled();
    } else {
      expect(fetchFile).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ cache: "no-store" }));
    }
  });

  it("Edit replaces the drawing in place and stamps the memo", async () => {
    const edited = await withScene();
    handle.exportPng.mockResolvedValue(new Blob([edited], { type: "image/png" }));
    mocks.uploadFile.mockResolvedValue(drawing);
    render(<DrawingViewer attachment={drawing} memo={memo} canEdit onClose={vi.fn()} onNoScene={vi.fn()} />);

    await startEditing();
    const surface = screen.getByRole("img");
    fireEvent.click(await screen.findByRole("button", { name: "common.save" }));

    await waitFor(() =>
      expect(mocks.updateMemo).toHaveBeenCalledWith({
        update: { name: memo.name },
        updateMask: ["update_time"],
        editSessionId: mocks.acquireMemoEditLock.mock.calls[0][0].sessionId,
      }),
    );
    expect(mocks.uploadFile.mock.calls[0][0].replaces).toBe(drawing.name);
    expect(mocks.uploadFile.mock.calls[0][1].editSessionId).toBe(mocks.acquireMemoEditLock.mock.calls[0][0].sessionId);
    // Back in the viewer, read-only again.
    await waitFor(() => expect(screen.getByRole("button", { name: "common.edit" })).toHaveFocus());
    expect(mocks.canvasProps.at(-1)?.readOnly).toBe(true);
    expect(screen.getByRole("img")).toBe(surface);
  });

  it("adds an edit of someone else's drawing beside it, and a retry reuses the uploaded copy", async () => {
    // The memo's author may change the memo but not replace or remove a file someone else uploaded.
    const othersDrawing = create(AttachmentSchema, { ...drawing, creator: "users/other" });
    const copy = create(AttachmentSchema, { name: "attachments/d2", filename: "drawing-2.canvas.png", type: "image/png" });
    handle.exportPng.mockResolvedValue(new Blob([await withScene()], { type: "image/png" }));
    mocks.getMemo.mockResolvedValue(create(MemoSchema, { ...memo, attachments: [othersDrawing] }));
    mocks.uploadFile.mockResolvedValue(copy);
    mocks.updateMemo.mockRejectedValueOnce(new Error("offline"));
    render(
      <DrawingViewer
        attachment={othersDrawing}
        memo={create(MemoSchema, { ...memo, attachments: [othersDrawing] })}
        canEdit
        onClose={vi.fn()}
        onNoScene={vi.fn()}
      />,
    );

    await startEditing();
    const done = await screen.findByRole("button", { name: "editor.drawing.save-copy" });
    fireEvent.click(done);
    await waitFor(() => expect(mocks.updateMemo).toHaveBeenCalledTimes(1));
    expect(mocks.uploadFile.mock.calls[0][0].replaces).toBeUndefined();
    const [{ update, updateMask }] = mocks.updateMemo.mock.calls[0];
    expect(updateMask).toEqual(["attachments"]);
    // Whole attachments, so the gallery keeps showing them while the update is pending.
    expect(update.attachments.map((item: { name: string; filename: string }) => [item.name, item.filename])).toEqual([
      [othersDrawing.name, othersDrawing.filename],
      [copy.name, copy.filename],
    ]);

    // A failed bind keeps the sheet open; retry binds the existing upload.
    await waitFor(() => expect(done).toBeEnabled());
    fireEvent.click(done);
    await waitFor(() => expect(mocks.updateMemo).toHaveBeenCalledTimes(2));
    expect(mocks.uploadFile).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole("button", { name: "common.edit" })).toBeInTheDocument());
  });
  it("retries only the timestamp after an acknowledged replacement", async () => {
    handle.exportPng.mockResolvedValue(new Blob([await withScene()], { type: "image/png" }));
    mocks.uploadFile.mockResolvedValue(drawing);
    mocks.updateMemo.mockRejectedValueOnce(new Error("timestamp offline"));
    render(<DrawingViewer attachment={drawing} memo={memo} canEdit onClose={vi.fn()} onNoScene={vi.fn()} />);
    await startEditing();
    const save = screen.getByRole("button", { name: "common.save" });
    fireEvent.click(save);
    await waitFor(() => expect(mocks.updateMemo).toHaveBeenCalledOnce());
    await waitFor(() => expect(save).toBeEnabled());
    expect(handle.markSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "editor.drawing.saved-needs-update" })).not.toHaveTextContent(
      "editor.drawing.saved-needs-update",
    );
    fireEvent.click(save);
    await waitFor(() => expect(mocks.updateMemo).toHaveBeenCalledTimes(2));
    expect(mocks.uploadFile).toHaveBeenCalledOnce();
  });

  it.each(["unchanged", "overwritten"])("checks an %s replacement receipt after reacquiring the lock", async (result) => {
    const editedBytes = await withScene(sceneAt(17));
    let storedBytes = await withScene();
    const fetchFile = vi.fn(async () => new Response(storedBytes));
    vi.stubGlobal("fetch", fetchFile);
    const renewal = Promise.withResolvers();
    const stamp = Promise.withResolvers();
    const copy = create(AttachmentSchema, { ...drawing, name: "attachments/retained-copy" });
    mocks.acquireMemoEditLock.mockResolvedValueOnce({ expiresInSeconds: 1 }).mockReturnValueOnce(renewal.promise);
    mocks.updateMemo.mockReturnValueOnce(stamp.promise);
    mocks.uploadFile
      .mockImplementationOnce(async () => {
        storedBytes = editedBytes;
        return drawing;
      })
      .mockResolvedValueOnce(copy);
    handle.exportPng.mockResolvedValue(new Blob([editedBytes], { type: "image/png" }));
    renderDrawing();

    await startEditing();
    const surface = screen.getByRole("img");
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(mocks.updateMemo).toHaveBeenCalledOnce());
    await waitFor(() => expect(mocks.acquireMemoEditLock).toHaveBeenCalledTimes(2));
    await act(async () => renewal.reject(new ConnectError("The edit lock expired.", Code.FailedPrecondition)));
    await act(async () => stamp.reject(new Error("The edit no longer holds the lock.")));
    if (result === "overwritten") storedBytes = await withScene(sceneAt(40));

    await startEditing();
    const newSessionId = mocks.acquireMemoEditLock.mock.calls[2][0].sessionId;
    expect(newSessionId).not.toBe(mocks.acquireMemoEditLock.mock.calls[0][0].sessionId);
    fetchFile.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() =>
      expect(fetchFile).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ cache: "no-store", headers: { "Cache-Control": "no-store" } }),
      ),
    );

    if (result === "overwritten") {
      const saveCopy = await screen.findByRole("button", { name: "editor.drawing.save-copy" });
      expect(mocks.updateMemo).toHaveBeenCalledOnce();
      expect(mocks.uploadFile).toHaveBeenCalledOnce();
      expect(handle.markSaved).not.toHaveBeenCalled();
      expect(screen.getByRole("img")).toBe(surface);
      fireEvent.click(saveCopy);
      await waitFor(() =>
        expect(mocks.updateMemo).toHaveBeenLastCalledWith({
          update: { name: memo.name, attachments: [drawing, copy] },
          updateMask: ["attachments"],
          editSessionId: newSessionId,
        }),
      );
      expect(mocks.uploadFile.mock.calls[1][0].replaces).toBeUndefined();
    } else {
      await waitFor(() => expect(mocks.updateMemo).toHaveBeenCalledTimes(2));
      expect(mocks.updateMemo).toHaveBeenLastCalledWith({
        update: { name: memo.name },
        updateMask: ["update_time"],
        editSessionId: newSessionId,
      });
      expect(mocks.uploadFile).toHaveBeenCalledOnce();
    }
  });

  it("annotates a plain image as a copy and binds against current membership", async () => {
    const source = create(AttachmentSchema, { ...drawing, name: "attachments/photo", filename: "photo.png" });
    const concurrent = create(AttachmentSchema, { name: "attachments/concurrent", filename: "elsewhere.txt" });
    const copy = create(AttachmentSchema, { ...drawing, name: "attachments/annotation" });
    mocks.getMemo.mockResolvedValue(create(MemoSchema, { ...memo, attachments: [source, concurrent] }));
    mocks.uploadFile.mockResolvedValue(copy);
    handle.insertImage.mockResolvedValue("background");
    handle.exportPng.mockResolvedValue(new Blob([await withScene()], { type: "image/png" }));
    vi.stubGlobal("fetch", async () => new Response(plainImage));
    renderDrawing({ attachment: source, memo: create(MemoSchema, { ...memo, attachments: [source] }), annotate: true });
    const save = await screen.findByRole("button", { name: "editor.drawing.save-copy" });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(mocks.updateMemo).toHaveBeenCalledOnce());
    expect(mocks.uploadFile.mock.calls[0][0].replaces).toBeUndefined();
    expect(mocks.updateMemo.mock.calls[0][0].update.attachments.map((item: { name: string }) => item.name)).toEqual([
      source.name,
      copy.name,
      concurrent.name,
    ]);
  });

  it("keeps an annotation and reuses its upload after losing the lock during save", async () => {
    const source = create(AttachmentSchema, { ...drawing, name: "attachments/photo", filename: "photo.png" });
    const current = create(MemoSchema, { ...memo, attachments: [source] });
    const copy = create(AttachmentSchema, { ...drawing, name: "attachments/annotation" });
    const upload = Promise.withResolvers<Attachment>();
    const renewal = Promise.withResolvers();
    const onClose = vi.fn();
    mocks.getMemo.mockResolvedValue(current);
    mocks.acquireMemoEditLock.mockResolvedValueOnce({ expiresInSeconds: 1 }).mockReturnValueOnce(renewal.promise);
    mocks.uploadFile.mockReturnValueOnce(upload.promise);
    handle.insertImage.mockResolvedValue("background");
    handle.exportPng.mockResolvedValue(new Blob([await withScene()], { type: "image/png" }));
    vi.stubGlobal("fetch", async () => new Response(plainImage));
    renderDrawing({ attachment: source, memo: current, annotate: true, onClose });
    const save = await screen.findByRole("button", { name: "editor.drawing.save-copy" });
    const surface = screen.getByRole("img");
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(mocks.uploadFile).toHaveBeenCalledOnce());
    await waitFor(() => expect(mocks.acquireMemoEditLock).toHaveBeenCalledTimes(2));

    await act(async () => renewal.reject(new ConnectError("The edit lock expired.", Code.FailedPrecondition)));
    expect(onClose).not.toHaveBeenCalled();
    const edit = screen.getByRole("button", { name: "common.edit" });
    expect(edit).toBeDisabled();
    expect(mocks.canvasProps.at(-1)?.readOnly).toBe(true);
    expect(screen.getByRole("img")).toBe(surface);

    await act(async () => upload.resolve(copy));
    await waitFor(() => expect(edit).toBeEnabled());
    expect(mocks.updateMemo).not.toHaveBeenCalled();
    expect(handle.markSaved).not.toHaveBeenCalled();

    handle.isDirty.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "common.close" }));
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "editor.drawing.keep-drawing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    await startEditing();
    const replacementSessionId = mocks.acquireMemoEditLock.mock.calls[2][0].sessionId;
    expect(replacementSessionId).not.toBe(mocks.acquireMemoEditLock.mock.calls[0][0].sessionId);
    fireEvent.click(screen.getByRole("button", { name: "editor.drawing.save-copy" }));
    await waitFor(() =>
      expect(mocks.updateMemo).toHaveBeenCalledExactlyOnceWith({
        update: { name: current.name, attachments: [source, copy] },
        updateMask: ["attachments"],
        editSessionId: replacementSessionId,
      }),
    );
    expect(mocks.uploadFile).toHaveBeenCalledOnce();
    expect(screen.getByRole("img")).toBe(surface);
  });
});

describe("drawings in a memo's gallery", () => {
  it("open in the drawing viewer, not the image viewer", async () => {
    const onImagePreview = vi.fn();
    render(<AttachmentGallery visual={[drawing]} onImagePreview={onImagePreview} drawings={{ memo, canEdit: false }} />);

    fireEvent.click(screen.getByRole("button", { name: drawing.filename }));

    expect(await screen.findByRole("dialog", { name: "editor.insert-menu.drawing" })).toBeInTheDocument();
    expect(onImagePreview).not.toHaveBeenCalled();
  });
});
