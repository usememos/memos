import type { ReactNode } from "react";
import type { MemoSuggestion } from "@/lib/memo-suggestions";
import type { Attachment } from "@/types/proto/api/attachment_service_pb";
import type { Location, Memo, Visibility } from "@/types/proto/api/memo_service_pb";
import type { EditorFileOrigin } from "../extensions";
import type { AudioRecorderStatus } from "../hooks/useAudioRecorder";
import type { DrawingSource, LocalFile } from "./attachment";

/** What MemoEditor hands an editing session: its subject, the host's defaults, and where the draft lives. */
export interface EditSessionProps {
  className?: string;
  /** The draft and caret storage key, derived from what is edited; see `draftKeyFor`. */
  draftKey: string;
  /** Inside a card that is the frame already: no background, border or padding of its own outside focus mode. */
  frameless?: boolean;
  /** Leads the timestamp row, before the time: the card's creator while it edits in place. */
  timestampLead?: ReactNode;
  placeholder?: string;
  /**
   * Existing memo to edit. The session starts from it, or from the draft of an earlier edit
   * that was not finished, and keeps a draft while the edit differs from the memo.
   */
  memo?: Memo;
  /** The live server reservation for editing an existing saved memo. */
  editSessionId?: string;
  /** Pauses input while the editor checks the lock after the browser restores the page. */
  editLockValidating?: boolean;
  /** The editor can save the Markdown content of a memo they do not manage. */
  contentOnly?: boolean;
  /** Drops a restored draft and starts the edit again from the memo as it is now. */
  onUseCurrentMemo?: () => void;
  parentMemoName?: string;
  /** The parent's Space, when the commenter is given it: a comment shared with a Space is filed there. */
  parentSpace?: string;
  /** Context-derived suggestions for a new top-level memo. */
  suggestions?: readonly MemoSuggestion[];
  /** Assigns a newly created top-level memo to this Space. Ignored for edits and comments. */
  defaultSpace?: string;
  /** The audience a new memo or comment starts with, and returns to after each save; see `defaultVisibilityFor`. */
  defaultVisibility?: Visibility;
  /** A callback can decide whether focus is still appropriate after draft restoration. */
  autoFocus?: boolean | (() => boolean);
  /**
   * Marks the instance as *hosted*: a host (the global composer dialog) presents
   * the editor in the focus-mode layout and owns that frame. The editor mounts
   * straight into focus mode, drops the view toggles that only make sense inline,
   * and exits by calling this to dismiss the host rather than collapsing in place.
   */
  onFocusModeExit?: () => void;
  /**
   * Reports inline focus-mode changes. A host reacts to the editor taking over
   * the viewport, e.g. the memo grid untraps its tile so the fixed focus-mode
   * surface is not contained by a transformed ancestor.
   */
  onFocusModeChange?: (isFocusMode: boolean) => void;
  /**
   * Default `createTime` for a *new* memo (create mode only). When set, the
   * editor seeds both `createTime` and `updateTime` to this value and renders
   * the timestamp popover so the user can adjust before saving. Tracked live:
   * if the prop changes after mount, the editor's timestamps re-sync. Ignored
   * in edit mode (when `memo` is set).
   */
  defaultCreateTime?: Date;
  onConfirm?: (memoName: string) => void;
  onCancel?: () => void;
  /** Reports save activity so external presentations can prevent dismissal mid-transaction. */
  onSavingChange?: (isSaving: boolean) => void;
}

export interface EditorContentProps {
  onSuggestTags?: (content: string) => void;
  placeholder?: string;
  sourceMode: EditorSourceModeToggle;
  /** Invoked by the in-editor save shortcut (Cmd/Ctrl+Enter). */
  onSubmit: () => void;
  onFiles: (files: File[], origin: EditorFileOrigin) => void;
}

/**
 * The ＋ menu's view toggles. They change how the editor presents itself
 * inline, so a hosted editor omits the whole group.
 */
export interface EditorViewToggles {
  onToggleFocusMode: () => void;
}

/** The composer's source-mode switch: a checked item in the ＋ menu. The text itself shows the mode. */
export interface EditorSourceModeToggle {
  isSourceMode: boolean;
  onToggle: () => void;
}

export interface EditorToolbarProps {
  onSave: () => void;
  onCancel?: () => void;
  contentOnly?: boolean;
  memoName?: string;
  /** Set when the editor composes a comment on this memo; picks the commit verb. */
  parentMemoName?: string;
  /** The Space that owns the memo being created or edited, if any. */
  space?: string;
  /** Only unscoped, new top-level memos can choose a destination. */
  canChooseSpace?: boolean;
  /** The audience the draft started with: a new memo placed in a Space leaves it for the Space's members, and returns to it. */
  defaultVisibility?: Visibility;
  onAudioRecorderClick: () => void;
  viewToggles?: EditorViewToggles;
  sourceMode: EditorSourceModeToggle;
  onInsertImages: (files: File[]) => void;
  /** Opens the drawing sheet for a new drawing. */
  onDrawingClick?: () => void;
}

export interface EditorMetadataProps {
  onTranscribeAttachment?: (attachment: Attachment) => void;
  transcribingAttachment?: string;
  transcriptionDisabled?: boolean;
  memoName?: string;
  uploadingLocalFileURLs: ReadonlySet<string>;
  onInsertAttachments: (attachments: Attachment[]) => void;
  onInsertLocalFiles: (localFiles: LocalFile[]) => void;
  /** Opens a drawing attachment in the drawing sheet. */
  onEditDrawing?: (source: DrawingSource) => void;
  /** The attachment row whose drawing is being opened. */
  openingDrawing?: string;
}

export interface AudioRecorderPanelProps {
  audioRecorder: { status: AudioRecorderStatus; elapsedSeconds: number };
  /** Active mic stream while recording; used for live waveform visualization. */
  mediaStream: MediaStream | null;
  onStop: () => void;
  onCancel: () => void;
  onTranscribe?: () => void;
  canTranscribe?: boolean;
  isTranscribing?: boolean;
}

export interface FocusModeOverlayProps {
  isActive: boolean;
  onToggle: () => void;
}

export interface FocusModeExitButtonProps {
  /** "minimize" collapses inline focus mode back into the page; "close" dismisses a host-owned frame. */
  action: "minimize" | "close";
  onExit: () => void;
}

export interface InsertMenuProps {
  isUploading?: boolean;
  isSaving?: boolean;
  contentOnly?: boolean;
  location?: Location;
  onLocationChange: (location?: Location) => void;
  memoName?: string;
  onAudioRecorderClick?: () => void;
  viewToggles?: EditorViewToggles;
  sourceMode: EditorSourceModeToggle;
  onInsertImages: (files: File[]) => void;
  onDrawingClick?: () => void;
}

export interface AudienceMenuProps {
  value: Visibility;
  onChange: (visibility: Visibility) => void;
  /** The memo's actual placement; independent of the ambient collection scope. */
  space?: string;
  onSpaceChange?: (space?: string) => void;
  disabled?: boolean;
}
