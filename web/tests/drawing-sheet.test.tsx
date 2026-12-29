import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CanvasProps } from "@usememos/canvas/react";
import { forwardRef, useImperativeHandle, useLayoutEffect } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import DrawingSheet from "@/components/DrawingSheet/DrawingSheet";

const calls: string[] = [];
const handle = {
  setTool: vi.fn(),
  setReadOnly: vi.fn((value: boolean) => {
    if (value) calls.push("freeze");
  }),
  getScene: vi.fn(() => ({ type: "memos-canvas", version: 1, elements: [], files: {}, appState: {} })),
  setScene: vi.fn(),
  setStyle: vi.fn(),
  undo: vi.fn(),
  redo: vi.fn(),
  deleteSelection: vi.fn(),
  canUndo: vi.fn(() => false),
  canRedo: vi.fn(() => false),
  focus: vi.fn(),
  zoomToFit: vi.fn(),
  zoomTo: vi.fn(),
  getViewport: vi.fn(() => ({ zoom: 1, scrollX: 0, scrollY: 0 })),
  insertImage: vi.fn(async () => "image1"),
  markSaved: vi.fn(),
  isDirty: vi.fn(() => false),
  exportPng: vi.fn(async () => {
    calls.push("exportPng");
    return new Blob(["png"], { type: "image/png" });
  }),
};

// Like the real component, the handle is attached before the engine exists and throws
// until the component's own layout effect has created it.
let mounted = false;
let canvasProps: CanvasProps = {};
vi.mock("@usememos/canvas/react", () => ({
  Canvas: forwardRef((props: CanvasProps, ref) => {
    canvasProps = props;
    useImperativeHandle(
      ref,
      () =>
        new Proxy(handle, {
          get: (target, key) => {
            if (!mounted) throw new Error(`Canvas is not mounted (${String(key)})`);
            return target[key as keyof typeof target];
          },
        }),
      [],
    );
    useLayoutEffect(() => {
      mounted = true;
      return () => {
        mounted = false;
      };
    }, []);
    return <div role="img" aria-label={props.ariaLabel} tabIndex={0} />;
  }),
}));

vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
  });
});

beforeEach(() => {
  calls.length = 0;
  handle.isDirty.mockReturnValue(false);
  handle.canUndo.mockReturnValue(false);
  handle.canRedo.mockReturnValue(false);
  handle.insertImage.mockResolvedValue("image1");
  handle.exportPng.mockImplementation(async () => {
    calls.push("exportPng");
    return new Blob(["png"], { type: "image/png" });
  });
});

describe("DrawingSheet", () => {
  it("opens as a near-full dialog with its controls floating on the paper, light in every theme", () => {
    render(<DrawingSheet mode="new" onDone={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByRole("dialog")).toHaveClass("w-[calc(100vw-48px)]", "h-[calc(100dvh-48px)]");
    for (const name of ["common.close", "editor.drawing.tool-pen", "editor.drawing.undo", "common.add"]) {
      expect(screen.getByRole("button", { name }).closest("[data-theme]")).toHaveAttribute("data-theme", "light");
    }
    // One bordered surface per group: the tools share a bar, while Close and Add stand alone.
    expect(screen.getByRole("button", { name: "editor.drawing.tool-pen" }).closest(".border-mu-edge")).not.toBeNull();
    for (const name of ["common.close", "common.add", "editor.drawing.zoom 100%"]) {
      expect(screen.getByRole("button", { name }).closest(".border-mu-edge")).toBeNull();
    }
    expect(screen.getByRole("button", { name: "editor.drawing.zoom 100%" })).toHaveTextContent("100%");
  });

  it("keeps typed text, exports and hands back a named PNG on Add", async () => {
    const onDone = vi.fn();
    render(<DrawingSheet mode="new" onDone={onDone} onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "common.add" }));

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(calls).toEqual(["freeze", "exportPng"]);
    const file = onDone.mock.calls[0][0] as File;
    expect(file.type).toBe("image/png");
    expect(file.name).toMatch(/^drawing-\d{8}-\d{6}\.canvas\.png$/);
  });

  it("closes at once when nothing changed, and asks first when the drawing has changes", async () => {
    const onClose = vi.fn();
    const { unmount } = render(<DrawingSheet mode="new" onDone={vi.fn()} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "common.close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();

    onClose.mockClear();
    handle.isDirty.mockReturnValue(true);
    render(<DrawingSheet mode="edit" onDone={vi.fn()} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "common.close" }));
    expect(await screen.findByText("editor.drawing.discard-edit-title")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "editor.drawing.discard" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("drives the canvas from the toolbar", () => {
    render(<DrawingSheet mode="new" onDone={vi.fn()} onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "editor.drawing.tool-rectangle" }));
    expect(handle.setTool).toHaveBeenLastCalledWith("rectangle");
    expect(screen.getByRole("button", { name: "editor.drawing.tool-rectangle" })).toHaveAttribute("aria-pressed", "true");

    expect(screen.getByRole("button", { name: "editor.drawing.undo" })).toBeDisabled();
  });

  it("offers finger drawing only after pen contact and only while editing", async () => {
    const props = { onDone: vi.fn(), onClose: vi.fn() };
    const { rerender } = render(<DrawingSheet mode="edit" {...props} />);
    const surface = screen.getByRole("img");
    const style = screen.getByRole("button", { name: "editor.drawing.style" });
    const name = "editor.drawing.draw-with-finger";
    const initial = canvasProps.toolOptions;
    expect(initial?.finger).toBe("auto");

    fireEvent.pointerDown(surface, { pointerType: "touch" });
    fireEvent.click(style);
    await screen.findByRole("group", { name: "editor.drawing.color" });
    expect(screen.queryByRole("switch", { name })).not.toBeInTheDocument();
    fireEvent.click(style);
    fireEvent.pointerDown(surface, { pointerType: "pen" });
    fireEvent.click(style);
    const toggle = await screen.findByRole("switch", { name });
    expect(toggle).not.toBeChecked();
    expect(canvasProps.toolOptions).toBe(initial);
    fireEvent.click(toggle);
    expect(canvasProps.toolOptions?.finger).toBe("draw");
    fireEvent.click(toggle);
    expect(canvasProps.toolOptions?.finger).toBe("auto");

    rerender(<DrawingSheet mode="view" {...props} />);
    expect(screen.queryByRole("switch", { name })).not.toBeInTheDocument();
  });

  it("offers finger drawing after a pen that only hovers, not after a finger or a mouse that moves", async () => {
    render(<DrawingSheet mode="edit" onDone={vi.fn()} onClose={vi.fn()} />);
    const surface = screen.getByRole("img");
    const style = screen.getByRole("button", { name: "editor.drawing.style" });
    const name = "editor.drawing.draw-with-finger";

    fireEvent.pointerMove(surface, { pointerType: "touch" });
    fireEvent.pointerMove(surface, { pointerType: "mouse" });
    fireEvent.click(style);
    await screen.findByRole("group", { name: "editor.drawing.color" });
    expect(screen.queryByRole("switch", { name })).not.toBeInTheDocument();
    fireEvent.click(style);
    fireEvent.pointerMove(surface, { pointerType: "pen" });
    fireEvent.click(style);
    expect(await screen.findByRole("switch", { name })).not.toBeChecked();
  });

  it("deletes the selection from the bar, and offers it only for a selection while editing", () => {
    handle.deleteSelection.mockClear();
    const props = { onDone: vi.fn(), onClose: vi.fn() };
    const { rerender } = render(<DrawingSheet mode="edit" {...props} />);
    const name = "editor.drawing.delete-selection";
    const select = (ids: string[]) => act(() => canvasProps.onSelectionChange?.(ids));

    // On a desktop the control keeps its place in the bar, like Undo, and waits for a selection.
    expect(screen.getByRole("button", { name })).toBeDisabled();
    expect(screen.getByRole("button", { name }).closest(".border-mu-edge")).toBe(
      screen.getByRole("button", { name: "editor.drawing.undo" }).closest(".border-mu-edge"),
    );

    select(["picture"]);
    expect(screen.getByRole("button", { name })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name }));
    expect(handle.deleteSelection).toHaveBeenCalledOnce();

    select([]);
    expect(screen.getByRole("button", { name })).toBeDisabled();

    select(["picture"]);
    rerender(<DrawingSheet mode="view" {...props} />);
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(handle.deleteSelection).toHaveBeenCalledOnce();
  });

  it("holds Delete back while the drawing is being saved", async () => {
    handle.deleteSelection.mockClear();
    let complete: () => void = () => undefined;
    const onDone = vi.fn(() => new Promise<void>((resolve) => (complete = resolve)));
    render(<DrawingSheet mode="edit" commitLabel="common.save" onDone={onDone} onClose={vi.fn()} />);
    const name = "editor.drawing.delete-selection";
    act(() => canvasProps.onSelectionChange?.(["picture"]));

    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(screen.getByRole("button", { name })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name }));
    expect(handle.deleteSelection).not.toHaveBeenCalled();
    complete();
    await waitFor(() => expect(screen.getByRole("button", { name })).toBeEnabled());
  });

  it("uses the zoom percentage to open zoom actions and updates the readout", async () => {
    let zoom = 1;
    handle.getViewport.mockImplementation(() => ({ zoom, scrollX: 0, scrollY: 0 }));
    handle.zoomTo.mockImplementation((value: number) => {
      zoom = value;
    });
    handle.zoomToFit.mockImplementation(() => {
      zoom = 0.5;
    });
    render(<DrawingSheet mode="new" onDone={vi.fn()} onClose={vi.fn()} />);
    const trigger = () => screen.getByRole("button", { name: /^editor\.drawing\.zoom \d+%$/ });
    const choose = async (name: string) => {
      fireEvent.click(trigger());
      fireEvent.click(await screen.findByRole("menuitem", { name }));
      await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    };
    await choose("map.zoom-in");
    expect(trigger()).toHaveTextContent("120%");
    await choose("map.zoom-out");
    expect(trigger()).toHaveTextContent("100%");
    await choose("editor.drawing.zoom-to-fit");
    expect(trigger()).toHaveTextContent("50%");
    await choose("attachment-preview.reset-zoom");
    expect(trigger()).toHaveTextContent("100%");
    expect(handle.markSaved).not.toHaveBeenCalled();
  });

  it("enables Undo as soon as a stroke ends, without waiting for the debounced change", () => {
    render(<DrawingSheet mode="new" onDone={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole("button", { name: "editor.drawing.undo" })).toBeDisabled();

    handle.canUndo.mockReturnValue(true);
    fireEvent.pointerUp(screen.getByRole("img", { name: "editor.insert-menu.drawing" }));

    expect(screen.getByRole("button", { name: "editor.drawing.undo" })).toBeEnabled();
  });

  it("draws on the same paper with the same ink in the light and the dark theme", () => {
    const themes: unknown[] = [];
    for (const theme of ["light", "dark"]) {
      document.documentElement.dataset.theme = theme;
      const { unmount } = render(<DrawingSheet mode="new" onDone={vi.fn()} onClose={vi.fn()} />);
      themes.push({ paper: canvasProps.theme?.paper, text: canvasProps.theme?.text });
      unmount();
    }
    delete document.documentElement.dataset.theme;

    expect(themes[0]).toEqual({ paper: "#fbfaf7", text: "#1a1a1a" });
    expect(themes[1]).toEqual(themes[0]);
  });

  it("opens the loaded scene in edit mode", () => {
    const scene = { type: "memos-canvas", version: 1, elements: [], files: {}, appState: {} };
    render(<DrawingSheet mode="edit" initialScene={scene as never} onDone={vi.fn()} onClose={vi.fn()} />);

    expect(canvasProps.initialScene).toBe(scene);
  });

  it("holds drawing and Add until the background picture is in", async () => {
    let finishInsert: (id: string) => void = () => undefined;
    handle.insertImage.mockImplementation(() => new Promise((resolve) => (finishInsert = resolve)));
    const onDone = vi.fn();
    render(<DrawingSheet mode="new" background={new Blob(["png"], { type: "image/png" })} onDone={onDone} onClose={vi.fn()} />);

    const done = screen.getByRole("button", { name: "common.add" });
    expect(done).toHaveAccessibleDescription("editor.blocks.loading");
    expect(done).toHaveTextContent("common.add");
    await waitFor(() => expect(handle.insertImage).toHaveBeenCalled());
    expect(done).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("img").parentElement).toHaveAttribute("aria-busy", "true");

    finishInsert("image1");
    await waitFor(() => expect(screen.getByRole("button", { name: "common.add" })).not.toHaveAttribute("aria-disabled"));
    expect(done).not.toHaveAttribute("aria-description");
    expect(screen.getByRole("img").parentElement).not.toHaveAttribute("aria-busy");
  });

  it("stays dirty when saving fails, so Close still asks before discarding", async () => {
    handle.exportPng.mockResolvedValue(new Blob(["png"], { type: "image/png" }));
    const onDone = vi.fn().mockRejectedValue(new Error("offline"));
    render(<DrawingSheet mode="new" onDone={onDone} onClose={vi.fn()} />);

    fireEvent.click(await screen.findByRole("button", { name: "common.add" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "common.add" })).toBeEnabled());
    expect(handle.markSaved).not.toHaveBeenCalled();
  });

  it("opens a picture without a scene as a locked background", async () => {
    const picture = new Blob(["png"], { type: "image/png" });
    render(<DrawingSheet mode="new" background={picture} onDone={vi.fn()} onClose={vi.fn()} />);

    await waitFor(() => expect(handle.insertImage).toHaveBeenCalledWith(picture, { background: true }));
    await waitFor(() => expect(handle.setScene).toHaveBeenCalledWith(handle.getScene()));
    expect(handle.markSaved).not.toHaveBeenCalled();
  });
});

describe("drawing save boundaries", () => {
  it("freezes input before export and keeps it frozen while the host save is pending", async () => {
    let complete: () => void = () => undefined;
    const onDone = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    render(<DrawingSheet mode="edit" commitLabel="common.save" onDone={onDone} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
    expect(handle.setReadOnly).toHaveBeenLastCalledWith(true);
    expect(handle.markSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "editor.drawing.tool-pen" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "common.close" })).toBeDisabled();
    complete();
    await waitFor(() => expect(handle.markSaved).toHaveBeenCalledOnce());
  });

  it("does not turn a failed background import into a blank editable drawing", async () => {
    handle.insertImage.mockResolvedValue(null as never);
    render(<DrawingSheet mode="new" background={new Blob(["bad"], { type: "image/png" })} onDone={vi.fn()} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "editor.drawing.image-failed" })).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "common.add" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "editor.drawing.tool-pen" })).toBeDisabled();
    expect(handle.setScene).not.toHaveBeenCalled();
  });

  it("offers the highlighter and the sticky note in the desktop bar", () => {
    render(<DrawingSheet mode="new" onDone={vi.fn()} onClose={vi.fn()} />);

    for (const tool of ["highlighter", "note"]) {
      fireEvent.click(screen.getByRole("button", { name: `editor.drawing.tool-${tool}` }));
      expect(handle.setTool).toHaveBeenLastCalledWith(tool);
      expect(screen.getByRole("button", { name: `editor.drawing.tool-${tool}` })).toHaveAttribute("aria-pressed", "true");
    }
    // A desktop has room for every tool: nothing is grouped.
    expect(screen.queryByRole("button", { name: "editor.drawing.tool-shapes" })).not.toBeInTheDocument();
  });

  it("shows the highlighter's own colors, and a note's papers without a width", async () => {
    render(<DrawingSheet mode="new" onDone={vi.fn()} onClose={vi.fn()} />);
    // Choosing a tool is a press outside the popover, which closes it: open it again for each tool.
    const colorsFor = async (tool: string, color: string) => {
      fireEvent.click(screen.getByRole("button", { name: `editor.drawing.tool-${tool}` }));
      await waitFor(() => expect(screen.queryByRole("group", { name: "editor.drawing.color" })).not.toBeInTheDocument());
      fireEvent.click(screen.getByRole("button", { name: "editor.drawing.style" }));
      return screen.findByRole("button", { name: `editor.drawing.color-${color}` });
    };

    expect(await colorsFor("highlighter", "yellow")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "editor.drawing.color-ink" })).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "editor.drawing.width" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "editor.drawing.color-pink" }));
    expect(handle.setStyle).toHaveBeenLastCalledWith({ highlightColor: "#f783ac" });

    fireEvent.click(await colorsFor("note", "green"));
    expect(handle.setStyle).toHaveBeenLastCalledWith({ noteColor: "#b2f2bb" });
    expect(screen.queryByRole("group", { name: "editor.drawing.width" })).not.toBeInTheDocument();

    // The pen keeps its ink: the other tools' colors never reach it.
    expect(await colorsFor("pen", "ink")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "editor.drawing.color-yellow" })).not.toBeInTheDocument();
  });

  it("puts the shapes and the note behind one control on a phone", async () => {
    const wide = window.matchMedia;
    window.matchMedia = (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    try {
      render(<DrawingSheet mode="new" onDone={vi.fn()} onClose={vi.fn()} />);

      // Seven controls: six in the tools group and the color.
      const tools = screen.getByRole("group", { name: "editor.drawing.tools" });
      expect(Array.from(tools.querySelectorAll("button"), (button) => button.getAttribute("aria-label"))).toEqual([
        "editor.drawing.tool-select",
        "editor.drawing.tool-pen",
        "editor.drawing.tool-highlighter",
        "editor.drawing.tool-eraser",
        "editor.drawing.tool-shapes",
        "editor.drawing.tool-text",
      ]);
      const shapes = screen.getByRole("button", { name: "editor.drawing.tool-shapes" });
      expect(shapes).toHaveAttribute("aria-pressed", "false");

      // Delete shows only for a selection, beside Close with Undo, so the seven controls below keep their places.
      const remove = "editor.drawing.delete-selection";
      expect(screen.queryByRole("button", { name: remove })).not.toBeInTheDocument();
      act(() => canvasProps.onSelectionChange?.(["picture"]));
      expect(screen.getByRole("button", { name: remove }).parentElement).toBe(
        screen.getByRole("button", { name: "common.close" }).parentElement?.parentElement,
      );
      expect(tools.parentElement?.querySelectorAll("button")).toHaveLength(7);
      handle.deleteSelection.mockClear();
      handle.focus.mockClear();
      fireEvent.click(screen.getByRole("button", { name: remove }));
      expect(handle.deleteSelection).toHaveBeenCalledOnce();
      expect(handle.focus).toHaveBeenCalledOnce();
      act(() => canvasProps.onSelectionChange?.([]));
      expect(screen.queryByRole("button", { name: remove })).not.toBeInTheDocument();

      fireEvent.click(shapes);
      for (const tool of ["rectangle", "ellipse", "arrow"]) {
        expect(await screen.findByRole("button", { name: `editor.drawing.tool-${tool}` })).toBeInTheDocument();
      }
      fireEvent.click(screen.getByRole("button", { name: "editor.drawing.tool-note" }));

      expect(handle.setTool).toHaveBeenLastCalledWith("note");
      await waitFor(() => expect(screen.queryByRole("button", { name: "editor.drawing.tool-note" })).not.toBeInTheDocument());
      expect(screen.getByRole("button", { name: "editor.drawing.tool-shapes" })).toHaveAttribute("aria-pressed", "true");
    } finally {
      window.matchMedia = wide;
    }
  });

  it("shows only the main action in the normal state", () => {
    render(<DrawingSheet mode="new" onDone={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "common.more" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "common.add" })).toBeInTheDocument();
  });
});
