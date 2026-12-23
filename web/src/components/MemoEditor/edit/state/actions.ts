import type { LocalFile } from "../types/attachment";
import type { EditorAction, EditorState, LoadingKey } from "./types";

export const editorActions = {
  initMemo: (payload: { content: string; metadata: EditorState["metadata"]; timestamps: EditorState["timestamps"] }): EditorAction => ({
    type: "INIT_MEMO",
    payload,
  }),

  updateContent: (content: string): EditorAction => ({
    type: "UPDATE_CONTENT",
    payload: { content },
  }),

  setMetadata: (metadata: Partial<EditorState["metadata"]>): EditorAction => ({
    type: "SET_METADATA",
    payload: metadata,
  }),

  addLocalFile: (file: LocalFile): EditorAction => ({
    type: "ADD_LOCAL_FILE",
    payload: file,
  }),

  removeLocalFile: (previewUrl: string): EditorAction => ({
    type: "REMOVE_LOCAL_FILE",
    payload: previewUrl,
  }),

  setLocalFiles: (files: LocalFile[]): EditorAction => ({
    type: "SET_LOCAL_FILES",
    payload: files,
  }),

  setAttachmentOrder: (order: string[]): EditorAction => ({
    type: "SET_ATTACHMENT_ORDER",
    payload: order,
  }),

  toggleFocusMode: (): EditorAction => ({
    type: "TOGGLE_FOCUS_MODE",
  }),

  setLoading: (key: LoadingKey, value: boolean): EditorAction => ({
    type: "SET_LOADING",
    payload: { key, value },
  }),

  setPendingInlineImageInsertions: (count: number, files: LocalFile[]): EditorAction => ({
    type: "SET_PENDING_INLINE_IMAGE_INSERTIONS",
    payload: { count, files },
  }),

  setTimestamps: (timestamps: Partial<EditorState["timestamps"]>): EditorAction => ({
    type: "SET_TIMESTAMPS",
    payload: timestamps,
  }),

  setRecorderBusy: (value: boolean): EditorAction => ({
    type: "SET_RECORDER_BUSY",
    payload: value,
  }),

  acceptSuggestion: (id: string): EditorAction => ({
    type: "ACCEPT_SUGGESTION",
    payload: id,
  }),

  setDrawingSaveError: (value: EditorState["drawingSaveError"]): EditorAction => ({ type: "SET_DRAWING_SAVE_ERROR", payload: value }),

  setDrawingMemoUpdate: (value: boolean): EditorAction => ({ type: "SET_DRAWING_MEMO_UPDATE", payload: value }),

  setRestoredEditDraft: (value: EditorState["restoredEditDraft"]): EditorAction => ({ type: "SET_RESTORED_EDIT_DRAFT", payload: value }),

  reset: (): EditorAction => ({
    type: "RESET",
  }),
};
