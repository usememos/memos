import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import {
  type CanvasError,
  type CanvasHandle,
  drawingFileName,
  MAX_ZOOM,
  MIN_ZOOM,
  type Scene,
  type ToolName,
  type ToolOptions,
} from "@usememos/canvas";
import { Canvas } from "@usememos/canvas/react";
import { AlertDialog, Button, Dialog, Field, Menu, Popover, Spinner, Switch, Toggle, ToggleGroup, Tooltip } from "@usememos/ui";
import {
  CircleAlertIcon,
  CircleIcon,
  EraserIcon,
  HighlighterIcon,
  ImagePlusIcon,
  MinusIcon,
  MousePointer2Icon,
  MoveUpRightIcon,
  PaletteIcon,
  PencilIcon,
  PlusIcon,
  Redo2Icon,
  RotateCcwIcon,
  ScanSearchIcon,
  ShapesIcon,
  SquareIcon,
  StickyNoteIcon,
  Trash2Icon,
  TypeIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { type ClipboardEvent, type MouseEvent, type PointerEvent, type ReactElement, useEffect, useRef, useState } from "react";
import useMediaQuery from "@/hooks/useMediaQuery";
import { showErrorToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { type Translations, useTranslate } from "@/utils/i18n";
import { primaryModifierGlyph } from "@/utils/platform";
import { DrawingDialogPopup, FloatingAction, FloatingBar, FloatingRow } from "./DrawingFrame";
import { DrawingActionError } from "./drawing";
import { DRAWING_HIGHLIGHTS, DRAWING_HUES, DRAWING_NOTE_PAPERS, useCanvasTheme } from "./useCanvasTheme";

interface Tool {
  name: ToolName;
  label: Translations;
  shortcut: string;
  icon: ReactElement;
}

const TOOLS: Tool[] = [
  { name: "select", label: "editor.drawing.tool-select", shortcut: "V", icon: <MousePointer2Icon /> },
  { name: "pen", label: "editor.drawing.tool-pen", shortcut: "P", icon: <PencilIcon /> },
  { name: "highlighter", label: "editor.drawing.tool-highlighter", shortcut: "M", icon: <HighlighterIcon /> },
  { name: "eraser", label: "editor.drawing.tool-eraser", shortcut: "E", icon: <EraserIcon /> },
  { name: "rectangle", label: "editor.drawing.tool-rectangle", shortcut: "R", icon: <SquareIcon /> },
  { name: "ellipse", label: "editor.drawing.tool-ellipse", shortcut: "O", icon: <CircleIcon /> },
  { name: "arrow", label: "editor.drawing.tool-arrow", shortcut: "A", icon: <MoveUpRightIcon /> },
  { name: "text", label: "editor.drawing.tool-text", shortcut: "T", icon: <TypeIcon /> },
  { name: "note", label: "editor.drawing.tool-note", shortcut: "N", icon: <StickyNoteIcon /> },
];
// One stable list, so the canvas does not reset its tools on every render.
const TOOL_NAMES = TOOLS.map((tool) => tool.name);
/**
 * On a phone these share one control, which opens them in a bar above it. Nine controls 44px
 * apart do not fit a 360px screen; with the shapes together the bar holds seven.
 */
const SHAPE_TOOLS: readonly ToolName[] = ["rectangle", "ellipse", "arrow", "note"];

/** A color choice; the key names it in `editor.drawing.color-<key>`. */
interface Swatch {
  key: "ink" | (typeof DRAWING_HUES)[number]["key"] | (typeof DRAWING_HIGHLIGHTS)[number]["key"];
  value: string;
}

const WIDTHS: { value: number; label: Translations }[] = [
  { value: 1, label: "editor.drawing.width-thin" },
  { value: 2, label: "editor.drawing.width-medium" },
  { value: 4, label: "editor.drawing.width-thick" },
];

export interface DrawingSheetProps {
  mode: "new" | "edit" | "view";
  /** Present only when the viewer permits editing. */
  onEdit?: () => void;
  loading?: boolean;
  /** The scene read from the drawing's original file. */
  initialScene?: Scene;
  commitLabel?: Translations;
  /** Returns the accepted scene when an acknowledged upload has already replaced the source. */
  onDiscard?: () => Scene | void | Promise<Scene | void>;
  submissionPending?: boolean;
  /** A picture to draw on: a file named like a drawing whose scene could not be read. */
  background?: Blob;
  /**
   * The finished drawing, a PNG with the scene embedded, named `drawing-YYYYMMDD-HHMMSS.canvas.png`.
   * A promise keeps the action busy until it settles; a rejection keeps the sheet open to retry.
   */
  onDone: (file: File) => void | Promise<void>;
  onClose: () => void;
}

/**
 * The drawing sheet: the paper fills the drawing dialog, with the controls floating on it.
 * `@usememos/canvas` draws and edits the scene; everything around it (the controls, strings,
 * theme, discard prompt) is memos'. On a phone the tools float at the bottom, in thumb
 * reach, with each control 44 px apart and the shapes behind one control.
 */
const DrawingSheet = ({
  mode,
  onEdit,
  loading = false,
  initialScene,
  background,
  commitLabel,
  onDiscard,
  submissionPending,
  onDone,
  onClose,
}: DrawingSheetProps) => {
  const t = useTranslate();
  const isWide = useMediaQuery("sm");
  // Small controls on a desktop; a phone keeps the 32px ones, 44px apart, for touch.
  const size = isWide ? "sm" : undefined;
  const { theme, ink, fontFamily } = useCanvasTheme();
  const canvasRef = useRef<CanvasHandle | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const isViewing = mode === "view";
  const [tool, setTool] = useState<ToolName>("pen");
  const [penUsed, setPenUsed] = useState(false);
  const [toolOptions, setToolOptions] = useState<Pick<ToolOptions, "finger">>({ finger: "auto" });
  const [history, setHistory] = useState({ undo: false, redo: false });
  const [hasSelection, setHasSelection] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const zoomFrame = useRef<number | undefined>(undefined);
  // Null follows the theme's ink, so a drawing started in one theme keeps reading in the other.
  const [color, setColor] = useState<string | null>(background ? "#e03131" : null);
  // The highlighter and the sticky note keep colors of their own, apart from the pen's.
  const [highlight, setHighlight] = useState<string>(DRAWING_HIGHLIGHTS[0].value);
  const [paper, setPaper] = useState<string>(DRAWING_NOTE_PAPERS[0].value);
  const [width, setWidth] = useState(2);
  const [shapesOpen, setShapesOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  // Drawing waits for a background picture, so no stroke can land before it and be marked saved with it.
  const [isPreparing, setIsPreparing] = useState(Boolean(background));
  const [commitError, setCommitError] = useState<Translations>();
  const [prepareFailed, setPrepareFailed] = useState(false);
  const busy = useRef(false);
  const locked = useRef(submissionPending);
  locked.current = isViewing || submissionPending;
  const preparing = useRef(Boolean(background));
  const alive = useRef(true);
  const actionLabel = commitLabel ?? (mode === "edit" ? "common.save" : "common.add");
  const title = t("editor.insert-menu.drawing");
  const currentColor = color ?? ink;

  // Runs once the canvas has mounted (see CanvasMounted): the pen is ready, and a
  // picture without a scene becomes the drawing's locked background.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (zoomFrame.current !== undefined) cancelAnimationFrame(zoomFrame.current);
    };
  }, []);

  useEffect(() => {
    if (isViewing) {
      if (editButtonRef.current) editButtonRef.current.focus();
      else canvasRef.current?.focus();
    } else {
      canvasRef.current?.setTool("pen");
      setTool("pen");
      setHistory({ undo: Boolean(canvasRef.current?.canUndo()), redo: Boolean(canvasRef.current?.canRedo()) });
      canvasRef.current?.focus();
    }
  }, [isViewing]);

  const setUpCanvas = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!isViewing) canvas.setTool("pen");
    syncZoom();
    if (!background) return;
    preparing.current = true;
    setIsPreparing(true);
    setPrepareFailed(false);
    canvas.setReadOnly(false);
    try {
      // The inert surface blocks user input while the import establishes its baseline.
      const id = await canvas.insertImage(background, { background: true });
      if (!alive.current) return;
      if (!id) throw new Error("Image preparation failed");
      canvas.setScene(canvas.getScene());
      canvas.setStyle({ strokeColor: "#e03131" });
      setColor("#e03131");
      canvas.zoomToFit();
      syncZoom();
      preparing.current = false;
      canvas.setReadOnly(false);
    } catch {
      if (alive.current) {
        setPrepareFailed(true);
        showErrorToast(t("editor.drawing.image-failed"));
      }
    } finally {
      if (alive.current) setIsPreparing(false);
    }
  };

  const syncHistory = () => {
    const canvas = canvasRef.current;
    setHistory({ undo: Boolean(canvas?.canUndo()), redo: Boolean(canvas?.canRedo()) });
    syncZoom();
  };

  const syncZoom = () => {
    const canvas = canvasRef.current;
    if (canvas) setZoom(canvas.getViewport().zoom);
  };

  const scheduleZoom = () => {
    if (zoomFrame.current !== undefined) return;
    zoomFrame.current = requestAnimationFrame(() => {
      zoomFrame.current = undefined;
      syncZoom();
    });
  };

  const changeZoom = (factor: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.zoomTo(canvas.getViewport().zoom * factor);
    syncZoom();
  };

  const handleCanvasError = (error: CanvasError) => {
    if (error.operation === "insert-image" || error.operation === "load-image") showErrorToast(t("editor.drawing.image-failed"));
    else if (error.operation === "export-png") showErrorToast(t("editor.drawing.export-failed"));
    // A face of the UI font stack that cannot load (a local() alias, say) falls back to the
    // next one in the stack; nothing for the person to act on.
  };

  const chooseTool = (next: ToolName) => {
    if (isViewing || busy.current || preparing.current || prepareFailed || submissionPending) return;
    setTool(next);
    canvasRef.current?.setTool(next);
  };

  const applyWidth = (strokeWidth: number) => {
    if (isViewing || busy.current || preparing.current || prepareFailed || submissionPending) return;
    canvasRef.current?.setStyle({ strokeWidth });
    setWidth(strokeWidth);
  };

  const insertImages = (files: File[]) => {
    if (isViewing || busy.current || preparing.current || prepareFailed || submissionPending) return;
    for (const file of files.filter((candidate) => candidate.type.startsWith("image/"))) {
      canvasRef.current?.insertImage(file).catch(() => showErrorToast(t("editor.drawing.image-failed")));
    }
  };

  // The eraser passes over a picture, so a pasted or picked one leaves only through this (or the Delete key).
  const deleteSelected = () => {
    if (isViewing || busy.current || preparing.current || prepareFailed || submissionPending) return;
    canvasRef.current?.deleteSelection();
    syncHistory();
    // On a phone the control goes with the selection; the keyboard focus returns to the drawing.
    if (!isWide) canvasRef.current?.focus();
  };

  // A pen that only hovers already holds a finger back, so moving counts as much as touching.
  const notePen = (event: PointerEvent) => {
    if (event.pointerType === "pen") setPenUsed(true);
  };

  // The drawing surface inserts pasted pictures itself; a paste anywhere else on the sheet lands there too.
  const handlePaste = (event: ClipboardEvent) => {
    if (surfaceRef.current?.contains(event.target as Node)) return;
    insertImages(Array.from(event.clipboardData.files));
  };

  const requestClose = () => {
    if (busy.current) return;
    if (!isViewing && canvasRef.current?.isDirty()) setDiscardOpen(true);
    else onClose();
  };

  const handleDone = async () => {
    const canvas = canvasRef.current;
    if (!canvas || isViewing || busy.current || preparing.current || prepareFailed) return;
    busy.current = true;
    setIsExporting(true);
    canvas.setReadOnly(true);
    setCommitError(undefined);
    try {
      const blob = await canvas.exportPng();
      await onDone(new File([blob], drawingFileName(), { type: "image/png" }));
      canvasRef.current?.markSaved();
    } catch (error) {
      console.error(error);
      const label = error instanceof DrawingActionError ? error.label : "editor.drawing.export-failed";
      setCommitError(label);
      showErrorToast(t(label));
    } finally {
      busy.current = false;
      canvasRef.current?.setReadOnly(Boolean(locked.current));
      if (alive.current) setIsExporting(false);
    }
  };

  const controlsDisabled = isExporting || isPreparing || prepareFailed || submissionPending;
  const toolToggle = (item: Tool, onChosen?: () => void) => (
    <Tooltip.Root key={item.name}>
      <Tooltip.Trigger
        render={
          <Toggle
            size={size}
            aria-label={t(item.label)}
            icon={item.icon}
            disabled={controlsDisabled}
            pressed={tool === item.name}
            onPressedChange={() => {
              chooseTool(item.name);
              onChosen?.();
            }}
          />
        }
      />
      <Tooltip.Popup shortcut={item.shortcut}>{t(item.label)}</Tooltip.Popup>
    </Tooltip.Root>
  );
  const shapeTools = TOOLS.filter((item) => SHAPE_TOOLS.includes(item.name));
  const activeShape = shapeTools.find((item) => item.name === tool);
  // The phone's one control for the shapes: it wears the shape in use, and opens the choice in
  // a bar of the same kind as the one it sits in.
  const shapesControl = (
    <PopoverPrimitive.Root key="shapes" open={shapesOpen} onOpenChange={setShapesOpen}>
      <Tooltip.Root>
        <Tooltip.Trigger
          render={
            <PopoverPrimitive.Trigger
              render={
                <Toggle
                  size={size}
                  aria-label={t("editor.drawing.tool-shapes")}
                  icon={activeShape?.icon ?? <ShapesIcon />}
                  disabled={controlsDisabled}
                  pressed={Boolean(activeShape)}
                />
              }
            />
          }
        />
        <Tooltip.Popup>{t("editor.drawing.tool-shapes")}</Tooltip.Popup>
      </Tooltip.Root>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner className="mu-positioner" side="top" sideOffset={10}>
          <PopoverPrimitive.Popup
            data-theme="light"
            aria-label={t("editor.drawing.tool-shapes")}
            className="mu-popup-motion flex items-center gap-3 rounded-mu-lg border border-mu-edge bg-mu-surface p-1"
          >
            {shapeTools.map((item) => toolToggle(item, () => setShapesOpen(false)))}
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
  const toolRow = (
    <div role="group" aria-label={t("editor.drawing.tools")} className={cn("flex items-center", isWide ? "gap-0.5" : "gap-3")}>
      {isWide
        ? TOOLS.map((item) => toolToggle(item))
        : TOOLS.map((item) => (SHAPE_TOOLS.includes(item.name) ? (item.name === SHAPE_TOOLS[0] ? shapesControl : null) : toolToggle(item)))}
    </div>
  );

  // The color control follows the tool: ink for drawing, and the highlighter's and the note's own colors.
  const palette = tool === "highlighter" ? "highlight" : tool === "note" ? "paper" : "ink";
  const swatches: readonly Swatch[] =
    palette === "highlight"
      ? DRAWING_HIGHLIGHTS
      : palette === "paper"
        ? DRAWING_NOTE_PAPERS
        : [{ key: "ink", value: ink }, ...DRAWING_HUES];
  const activeColor = palette === "highlight" ? highlight : palette === "paper" ? paper : currentColor;
  // A pale paper would vanish on the white bar, so its swatch gets a darker edge of the same hue.
  const swatchStyle = (value: string) => ({
    color: palette === "paper" ? `color-mix(in oklch, ${value} 78%, black)` : value,
    fill: value,
  });
  // A press on a color control, Undo or Redo must not take the keyboard focus from text that is being typed:
  // an open note would close before its paper is set, and Undo would remove it instead of taking back typing.
  // The keyboard still reaches the controls.
  const keepTextOpen = (event: MouseEvent) => event.preventDefault();
  const focusForKeyboardOnly = (type: string) => type === "keyboard";
  const chooseColor = (swatch: Swatch) => {
    if (palette === "highlight") {
      canvasRef.current?.setStyle({ highlightColor: swatch.value });
      setHighlight(swatch.value);
    } else if (palette === "paper") {
      canvasRef.current?.setStyle({ noteColor: swatch.value });
      setPaper(swatch.value);
    } else {
      canvasRef.current?.setStyle({ strokeColor: swatch.value });
      setColor(swatch.key === "ink" ? null : swatch.value);
    }
  };
  const styleControl = (
    <Popover.Root>
      <Tooltip.Root>
        <Tooltip.Trigger
          render={
            <Popover.Trigger
              render={
                <Button
                  variant="ghost"
                  size={size}
                  disabled={controlsDisabled}
                  aria-label={t("editor.drawing.style")}
                  icon={<CircleIcon style={swatchStyle(activeColor)} />}
                  onMouseDown={keepTextOpen}
                />
              }
            />
          }
        />
        <Tooltip.Popup>{t("editor.drawing.style")}</Tooltip.Popup>
      </Tooltip.Root>
      <Popover.Popup
        side={isWide ? "bottom" : "top"}
        aria-label={t("editor.drawing.style")}
        initialFocus={focusForKeyboardOnly}
        finalFocus={focusForKeyboardOnly}
      >
        <div className="flex flex-col gap-2">
          <span className="mu-label-sm text-mu-text-secondary">{t("editor.drawing.color")}</span>
          <div
            role="group"
            aria-label={t("editor.drawing.color")}
            className={cn("grid justify-items-start", isWide ? "grid-cols-8 gap-0.5" : "grid-cols-4 gap-3")}
          >
            {swatches.map((swatch) => (
              <Tooltip.Root key={swatch.key}>
                <Tooltip.Trigger
                  render={
                    <Toggle
                      aria-label={t(`editor.drawing.color-${swatch.key}`)}
                      pressed={activeColor.toLowerCase() === swatch.value.toLowerCase()}
                      onPressedChange={() => chooseColor(swatch)}
                      onMouseDown={keepTextOpen}
                      icon={<CircleIcon style={swatchStyle(swatch.value)} />}
                    />
                  }
                />
                <Tooltip.Popup>{t(`editor.drawing.color-${swatch.key}`)}</Tooltip.Popup>
              </Tooltip.Root>
            ))}
          </div>
        </div>
        {/* A sticky note has no outline, so it has no width to choose. */}
        {palette !== "paper" && (
          <div className="flex flex-col gap-2">
            <span className="mu-label-sm text-mu-text-secondary">{t("editor.drawing.width")}</span>
            <ToggleGroup
              fullWidth
              aria-label={t("editor.drawing.width")}
              value={[String(width)]}
              onValueChange={([next]) => next && applyWidth(Number(next))}
            >
              {WIDTHS.map((option) => (
                <Toggle key={option.value} value={String(option.value)}>
                  {t(option.label)}
                </Toggle>
              ))}
            </ToggleGroup>
          </div>
        )}
        {penUsed && !isViewing && (
          <Field.Root>
            <Field.Label className="min-h-11 items-center">
              <Switch
                checked={toolOptions.finger === "draw"}
                onCheckedChange={(checked) => setToolOptions({ finger: checked ? "draw" : "auto" })}
              />
              {t("editor.drawing.draw-with-finger")}
            </Field.Label>
          </Field.Root>
        )}
      </Popover.Popup>
    </Popover.Root>
  );

  const modifier = primaryModifierGlyph();
  const historyControls = (
    <>
      {(isWide || history.undo) && (
        <IconAction
          size={size}
          label={t("editor.drawing.undo")}
          shortcut={`${modifier} Z`}
          icon={<Undo2Icon />}
          disabled={!history.undo || controlsDisabled}
          onMouseDown={keepTextOpen}
          onClick={() => {
            canvasRef.current?.undo();
            syncHistory();
            if (!isWide) canvasRef.current?.focus();
          }}
        />
      )}
      {(isWide || history.redo) && (
        <IconAction
          size={size}
          label={t("editor.drawing.redo")}
          shortcut={`⇧ ${modifier} Z`}
          icon={<Redo2Icon />}
          disabled={!history.redo || controlsDisabled}
          onMouseDown={keepTextOpen}
          onClick={() => {
            canvasRef.current?.redo();
            syncHistory();
            if (!isWide) canvasRef.current?.focus();
          }}
        />
      )}
    </>
  );
  // Like Undo and Redo: always in the desktop bar, and on a phone only while there is something to delete.
  const deleteControl = (isWide || hasSelection) && (
    <IconAction
      size={size}
      label={t("editor.drawing.delete-selection")}
      icon={<Trash2Icon />}
      disabled={!hasSelection || controlsDisabled}
      onMouseDown={keepTextOpen}
      onClick={deleteSelected}
    />
  );
  const cancelButton = (
    <div className="flex items-center gap-1" data-theme="light">
      <Tooltip.Root>
        <Tooltip.Trigger
          render={
            <Button
              variant="ghost"
              size={size}
              aria-label={t("common.close")}
              icon={<XIcon />}
              onClick={() => void requestClose()}
              disabled={isExporting}
            />
          }
        />
        <Tooltip.Popup>{t("common.close")}</Tooltip.Popup>
      </Tooltip.Root>
    </div>
  );
  const exception = prepareFailed || commitError;
  const doneButton = (
    <div className="flex items-center gap-1" data-theme="light">
      {exception && (
        <IconAction
          size={size}
          label={t(prepareFailed ? "editor.drawing.image-failed" : (commitError ?? "editor.drawing.export-failed"))}
          icon={<CircleAlertIcon />}
          disabled={isExporting}
          onClick={() => {
            if (prepareFailed) void setUpCanvas();
          }}
        />
      )}
      <Button
        variant="primary"
        size={size}
        onClick={handleDone}
        disabled={isPreparing || prepareFailed}
        loading={isExporting || isPreparing}
        loadingLabel={isPreparing ? t("editor.blocks.loading") : t(actionLabel)}
      >
        {t(actionLabel)}
      </Button>
    </div>
  );

  return (
    <Dialog.Root
      open
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        // The sheet closes only through requestClose, which asks first when there are changes.
        eventDetails.cancel();
        // Escape on the drawing surface leaves the current tool or selection; it belongs to the canvas.
        const escapeOnSurface =
          !isViewing && eventDetails.reason === "escape-key" && surfaceRef.current?.contains(eventDetails.event.target as Node);
        if (!escapeOnSurface) void requestClose();
      }}
    >
      <DrawingDialogPopup label={title}>
        <div className="relative h-full w-full" style={{ background: theme.paper }} onPaste={handlePaste}>
          <Dialog.Title className="mu-visually-hidden">{title}</Dialog.Title>

          {/* Undo and redo follow every gesture and shortcut as it ends; onChange alone is debounced. */}
          <div
            ref={surfaceRef}
            className={cn("absolute inset-0", isPreparing && "pointer-events-none")}
            inert={isPreparing || prepareFailed || zoomMenuOpen}
            aria-busy={isPreparing || undefined}
            onPointerDownCapture={notePen}
            onPointerMoveCapture={notePen}
            onPointerUp={syncHistory}
            onPointerCancel={syncHistory}
            onPointerMove={scheduleZoom}
            onWheel={scheduleZoom}
            onKeyUp={syncHistory}
          >
            {loading ? (
              <div className="absolute inset-0 flex items-center justify-center">
                <Spinner label={t("editor.blocks.loading")} />
              </div>
            ) : (
              <>
                <Canvas
                  ref={canvasRef}
                  className="absolute inset-0"
                  readOnly={isViewing || isExporting || prepareFailed || submissionPending}
                  autoFocus={!isViewing && !background}
                  ariaLabel={title}
                  initialScene={initialScene}
                  theme={theme}
                  tools={TOOL_NAMES}
                  toolOptions={toolOptions}
                  fontFamily={fontFamily}
                  onChange={syncHistory}
                  onToolChange={setTool}
                  onSelectionChange={(ids) => setHasSelection(ids.length > 0)}
                  onError={handleCanvasError}
                />
                <CanvasMounted onMounted={setUpCanvas} />
              </>
            )}
          </div>

          <FloatingRow edge="top" className="sm:min-h-[34px]">
            <FloatingAction>
              <div className="flex items-center gap-3 sm:gap-0.5">
                {cancelButton}
                {!isWide && !isViewing && historyControls}
                {!isWide && !isViewing && deleteControl}
              </div>
            </FloatingAction>
            {isWide && !isViewing && (
              <FloatingBar>
                {toolRow}
                <Divider />
                {styleControl}
                <Divider />
                {historyControls}
                {deleteControl}
                <Divider />
                <IconAction
                  size={size}
                  label={t("editor.insert-menu.insert-image")}
                  icon={<ImagePlusIcon />}
                  onClick={() => fileInputRef.current?.click()}
                />
              </FloatingBar>
            )}
            <FloatingAction>
              {isViewing
                ? onEdit && (
                    <Button ref={editButtonRef} variant="ghost" size={size} icon={<PaletteIcon />} disabled={loading} onClick={onEdit}>
                      {t("common.edit")}
                    </Button>
                  )
                : doneButton}
            </FloatingAction>
          </FloatingRow>
          <FloatingRow edge="bottom" className="justify-start max-sm:bottom-[calc(64px+env(safe-area-inset-bottom))]">
            <FloatingAction>
              <Menu.Root open={zoomMenuOpen} onOpenChange={setZoomMenuOpen}>
                <Menu.Trigger
                  render={
                    <Button
                      variant="ghost"
                      size={size}
                      disabled={loading}
                      className="min-w-14 tabular-nums"
                      aria-label={`${t("editor.drawing.zoom")} ${Math.round(zoom * 100)}%`}
                    />
                  }
                >
                  {Math.round(zoom * 100)}%
                </Menu.Trigger>
                <Menu.Popup side="top" align="start" data-theme="light" aria-label={t("editor.drawing.zoom")}>
                  <Menu.Item icon={<PlusIcon />} disabled={zoom >= MAX_ZOOM} onClick={() => changeZoom(1.2)}>
                    {t("map.zoom-in")}
                  </Menu.Item>
                  <Menu.Item icon={<MinusIcon />} disabled={zoom <= MIN_ZOOM} onClick={() => changeZoom(1 / 1.2)}>
                    {t("map.zoom-out")}
                  </Menu.Item>
                  <Menu.Separator />
                  <Menu.Item
                    icon={<ScanSearchIcon />}
                    onClick={() => {
                      canvasRef.current?.zoomToFit();
                      syncZoom();
                    }}
                  >
                    {t("editor.drawing.zoom-to-fit")}
                  </Menu.Item>
                  <Menu.Item
                    icon={<RotateCcwIcon />}
                    onClick={() => {
                      canvasRef.current?.zoomTo(1);
                      syncZoom();
                    }}
                  >
                    {t("attachment-preview.reset-zoom")}
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Root>
            </FloatingAction>
          </FloatingRow>
          {!isWide && !isViewing && (
            <>
              {/* The tools in thumb reach. Under 380px the divider goes and the bar nears the
                  edges, so a 360px screen keeps 44px between targets. */}
              <FloatingRow edge="bottom" className="max-[380px]:inset-x-1.5">
                <FloatingBar className="gap-3">
                  {toolRow}
                  <Divider className="mx-0 max-[380px]:hidden" />
                  {styleControl}
                </FloatingBar>
              </FloatingRow>
            </>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(event) => {
              insertImages(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
        </div>

        <AlertDialog.Root open={discardOpen} onOpenChange={setDiscardOpen}>
          <AlertDialog.Popup>
            <AlertDialog.Title>
              {t(mode === "edit" ? "editor.drawing.discard-edit-title" : "editor.drawing.discard-title")}
            </AlertDialog.Title>
            <AlertDialog.Description>
              {t(commitError ?? (mode === "edit" ? "editor.drawing.discard-edit-description" : "editor.drawing.discard-description"))}
            </AlertDialog.Description>
            <AlertDialog.Footer>
              <AlertDialog.Close render={<Button variant="ghost">{t("editor.drawing.keep-drawing")}</Button>} />
              <Button
                variant="danger"
                onClick={async () => {
                  try {
                    const accepted = (await onDiscard?.()) ?? initialScene;
                    if (accepted) canvasRef.current?.setScene(accepted);
                    setCommitError(undefined);
                    syncHistory();
                    setDiscardOpen(false);
                    onClose();
                  } catch {
                    showErrorToast(t("editor.drawing.export-failed"));
                  }
                }}
              >
                {t("editor.drawing.discard")}
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Popup>
        </AlertDialog.Root>
      </DrawingDialogPopup>
    </Dialog.Root>
  );
};

/**
 * Calls back once, after the canvas beside it has mounted. The canvas creates its engine in
 * a layout effect inside the dialog's portal, which mounts after the sheet's own effects;
 * a sibling's passive effect runs after every layout effect, so the handle is live by then.
 */
const CanvasMounted = ({ onMounted }: { onMounted: () => void }) => {
  const callback = useRef(onMounted);
  useEffect(() => {
    callback.current();
  }, []);
  return null;
};

/** An icon-only ghost Button named by its Tooltip, as every icon control in memos. */
const IconAction = ({
  label,
  icon,
  size,
  shortcut,
  disabled,
  onMouseDown,
  onClick,
}: {
  label: string;
  icon: ReactElement;
  size?: "sm";
  shortcut?: string;
  disabled?: boolean;
  onMouseDown?: (event: MouseEvent) => void;
  onClick: () => void;
}) => (
  <Tooltip.Root>
    <Tooltip.Trigger
      render={
        <Button
          variant="ghost"
          size={size}
          aria-label={label}
          icon={icon}
          disabled={disabled}
          onMouseDown={onMouseDown}
          onClick={onClick}
        />
      }
    />
    <Tooltip.Popup shortcut={shortcut}>{label}</Tooltip.Popup>
  </Tooltip.Root>
);

const Divider = ({ className }: { className?: string }) => (
  <span aria-hidden className={cn("mx-1 h-5 w-px shrink-0 bg-mu-line", className)} />
);

export default DrawingSheet;
