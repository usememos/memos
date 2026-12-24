import { parseMemoAst } from "@/lib/memo-ast";
import type { Translations } from "@/utils/i18n";
import { findInvalidManagedAttachmentReferences } from "@/utils/managed-attachment";
import type { EditorState } from "../state";

export interface ValidationResult {
  valid: boolean;
  reason?: Translations;
  detail?: string;
}

const isBlank = (content: string): boolean => {
  const trimmed = content.trimStart();
  if (!trimmed) return true;

  // Only an entity or a Markdown hard break can start an escaped whitespace-only
  // draft. Skip parsing ordinary text on every keystroke.
  if (!trimmed.startsWith("&") && !trimmed.startsWith("\\")) return false;

  return parseMemoAst(content).children.every(
    (block) =>
      block.type === "paragraph" &&
      block.children.every(
        (node) => node.type === "hardBreak" || node.type === "softBreak" || (node.type === "text" && !node.value.trim()),
      ),
  );
};

export const validationService = {
  canSave(state: EditorState): ValidationResult {
    // Cannot save while loading initial content
    if (state.ui.isLoading.loading) {
      return { valid: false, reason: "editor.validation.loading-content" };
    }

    // Must have content, attachment, or local file
    if (state.metadata.attachments.length === 0 && state.localFiles.length === 0 && isBlank(state.content)) {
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
