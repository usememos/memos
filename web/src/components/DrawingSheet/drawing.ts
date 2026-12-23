import type { Scene } from "@usememos/canvas";
import type { Attachment } from "@/types/proto/api/attachment_service_pb";
import { fetchAttachmentFile } from "@/utils/attachment";
import type { Translations } from "@/utils/i18n";

/**
 * A drawing is a PNG attachment with its editable scene embedded. The name is a hint
 * (`drawing-YYYYMMDD-HHMMSS.canvas.png`); the scene chunk inside the file is the truth.
 */
export const DRAWING_FILENAME_SUFFIX = ".canvas.png";

export const isDrawingFilename = (filename: string): boolean => filename.toLowerCase().endsWith(DRAWING_FILENAME_SUFFIX);

/**
 * What "Edit drawing" opens: the scene read from the file, or, without one, the file as a background picture.
 * `newerFormat` marks a drawing saved in a scene format this build cannot read yet: it shows as a picture, and
 * the person is told to update instead of being handed a flat copy to draw on.
 */
export type DrawingContent =
  | { scene: Scene; background?: undefined; newerFormat?: undefined }
  | { scene?: undefined; background: Blob; newerFormat: boolean };

/**
 * Downloads the original file of a saved drawing. Never the thumbnail: that is a
 * re-encoded JPEG without the scene.
 */
export const fetchDrawingFile = async (attachment: Attachment, options?: Pick<RequestInit, "signal" | "cache">): Promise<Blob> =>
  (await fetchAttachmentFile(attachment, options)).blob();

/** Reads the scene out of a drawing file. The canvas package loads only when a drawing is opened. */
export const readDrawing = async (file: Blob): Promise<DrawingContent> => {
  const { readScenePng } = await import("@usememos/canvas");
  const { scene, reason } = await readScenePng(file);
  return scene ? { scene } : { background: file, newerFormat: reason === "version-too-high" };
};

export class DrawingActionError extends Error {
  constructor(public readonly label: Translations) {
    super(label);
  }
}

export const sceneContent = (scene: Scene) =>
  JSON.stringify({
    elements: scene.elements,
    files: scene.files,
    background: scene.appState.viewBackgroundColor,
    handDrawn: scene.appState.handDrawn,
  });
