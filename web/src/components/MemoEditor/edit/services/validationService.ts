import type { Translations } from "@/utils/i18n";
import { findInvalidManagedAttachmentReferences } from "@/utils/managed-attachment";
import type { EditorState } from "../state";

export interface ValidationResult {
  valid: boolean;
  reason?: Translations;
  detail?: string;
}

// The editor serializer escapes whitespace as entities so Markdown keeps it
// ("   " serializes to "&#32; &#32;\n"), which trim() cannot see. Entities for
// visible characters ("&#124;" for "|") still count as content.
const ENTITY_PATTERN = /&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/g;

// Named character references are case-sensitive: "&NBSP;" is not "&nbsp;", so
// an invalid casing stays literal visible text. The set holds the exact valid
// names, including mixed-case aliases for the same codepoints.
const NAMED_WHITESPACE = new Set(["nbsp", "NonBreakingSpace", "ensp", "emsp", "thinsp", "ThinSpace"]);

const decodeEntity = (entity: string): string | undefined => {
  const inner = entity.slice(1, -1);
  if (NAMED_WHITESPACE.has(inner)) return " ";
  if (!inner.startsWith("#")) return undefined;
  const codePoint = inner[1] === "x" || inner[1] === "X" ? Number.parseInt(inner.slice(2), 16) : Number.parseInt(inner.slice(1), 10);
  return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : undefined;
};

const isBlank = (content: string): boolean =>
  content
    .replace(ENTITY_PATTERN, (entity) => {
      const decoded = decodeEntity(entity);
      return decoded !== undefined && /\s/.test(decoded) ? " " : entity;
    })
    .trim() === "";

export const validationService = {
  canSave(state: EditorState): ValidationResult {
    // Cannot save while loading initial content
    if (state.ui.isLoading.loading) {
      return { valid: false, reason: "editor.validation.loading-content" };
    }

    // Must have content, attachment, or local file
    if (isBlank(state.content) && state.metadata.attachments.length === 0 && state.localFiles.length === 0) {
      return { valid: false, reason: "editor.validation.content-required" };
    }

    // Cannot save while uploading
    if (state.ui.isLoading.uploading) {
      return { valid: false, reason: "editor.validation.wait-for-upload" };
    }

    if (state.ui.pendingInlineImageInsertions > 0) {
      return { valid: false, reason: "editor.validation.resolve-image-uploads" };
    }

    // The API rejects these outright, so catch them here rather than letting the
    // save fail with an opaque error that doesn't say which URL is at fault.
    const [invalidReference] = findInvalidManagedAttachmentReferences(state.content);
    if (invalidReference) {
      return { valid: false, reason: "editor.validation.unsupported-attachment-image-url", detail: invalidReference };
    }

    if (state.ui.isLoading.transcribing) {
      return { valid: false, reason: "editor.audio-recorder.transcribing" };
    }

    // Cannot save while audio recorder is active
    if (state.recorderBusy) {
      return { valid: false, reason: "editor.validation.finish-audio-recording" };
    }

    if (state.ui.isLoading.saving) {
      return { valid: false, reason: "editor.validation.save-in-progress" };
    }

    return { valid: true };
  },
};
