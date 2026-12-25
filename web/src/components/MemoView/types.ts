import type { RefObject } from "react";
import type { Memo } from "@/types/proto/api/memo_service_pb";

/** How the header names the memo's time: relative to now, or just the clock time for lists that already name the day. */
export type MemoTimeDisplay = "relative" | "time";

export interface MemoViewProps {
  memo: Memo;
  compact?: boolean;
  timeDisplay?: MemoTimeDisplay;
  showCreator?: boolean;
  showVisibility?: boolean;
  showPinned?: boolean;
  showSpace?: boolean;
  className?: string;
  parentPage?: string;
  shareImageDialogOpen?: boolean;
  onShareImageDialogOpenChange?: (open: boolean) => void;
}

export interface MemoViewHandle {
  openEditor: () => void;
}

export interface MemoHeaderProps {
  cardRef?: RefObject<HTMLElement | null>;
  timeDisplay?: MemoTimeDisplay;
  showCreator?: boolean;
  showVisibility?: boolean;
  showSpace?: boolean;
}

export interface MemoBodyProps {
  compact?: boolean;
  /** Mount the session as soon as editing is requested, including while it loads. */
  editorOpen?: boolean;
  /** Mirrors the header's: while editing, the session's timestamp row leads with the creator. */
  showCreator?: boolean;
}
