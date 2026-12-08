import { fromJson, type JsonValue, toJson } from "@bufbuild/protobuf";
import type { EditorMode } from "@usememos/editor";
import type { Attachment } from "@/types/proto/api/attachment_service_pb";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";

import { type Location, LocationSchema, Visibility } from "@/types/proto/api/memo_service_pb";
import type { EditorSelection } from "../types/editorController";

export const CACHE_DEBOUNCE_DELAY = 500;

const pendingSaves = new Map<string, number>();
// A selection's shape depends on the editor mode it was taken in, so each one keeps its mode.
const cursors = new Map<string, { selection: EditorSelection; mode: EditorMode }>();
const STRUCTURED_CACHE_ENTRY_KIND = "memos.editor-cache";
const STRUCTURED_CACHE_ENTRY_VERSION = 3;

export interface EditorDraft {
  content: string;
  attachments: Attachment[];
  space?: string;
  visibility?: Visibility;
  /** Undefined for legacy drafts; null explicitly remembers a removed location. */
  location?: Location | null;
  /**
   * Only on the draft of an edit: the memo's update time when the edit began, as an ISO
   * string. A different time on the memo later means it was saved again in between.
   */
  baseUpdateTime?: string;
}

function deserializeDraft(raw: string): EditorDraft {
  try {
    const parsed = JSON.parse(raw) as {
      kind?: unknown;
      version?: unknown;
      content?: unknown;
      attachments?: unknown;
      location?: unknown;
      space?: unknown;
      visibility?: unknown;
      baseUpdateTime?: unknown;
    };
    if (parsed.kind === STRUCTURED_CACHE_ENTRY_KIND && parsed.version === 1 && typeof parsed.content === "string") {
      return { content: parsed.content, attachments: [] };
    }
    if (
      parsed.kind === STRUCTURED_CACHE_ENTRY_KIND &&
      (parsed.version === 2 || parsed.version === STRUCTURED_CACHE_ENTRY_VERSION) &&
      typeof parsed.content === "string"
    ) {
      const attachments = Array.isArray(parsed.attachments)
        ? parsed.attachments.flatMap((value) => {
            try {
              return [fromJson(AttachmentSchema, value as JsonValue, { ignoreUnknownFields: true })];
            } catch {
              return [];
            }
          })
        : [];
      let location: Location | null | undefined;
      if (parsed.version === STRUCTURED_CACHE_ENTRY_VERSION) {
        location = null;
        if (parsed.location) {
          try {
            location = fromJson(LocationSchema, parsed.location as JsonValue, { ignoreUnknownFields: true });
          } catch {
            /* Ignore malformed metadata. */
          }
        }
      }
      const space = typeof parsed.space === "string" && parsed.space.startsWith("spaces/") ? parsed.space : undefined;
      const visibility = [Visibility.PRIVATE, Visibility.PROTECTED, Visibility.PUBLIC, Visibility.SPACE].includes(
        parsed.visibility as Visibility,
      )
        ? (parsed.visibility as Visibility)
        : undefined;
      const baseUpdateTime = typeof parsed.baseUpdateTime === "string" ? parsed.baseUpdateTime : undefined;
      return {
        content: parsed.content,
        attachments,
        ...(location !== undefined ? { location } : {}),
        space,
        visibility,
        ...(baseUpdateTime !== undefined ? { baseUpdateTime } : {}),
      };
    }
  } catch {
    // Drafts have historically been stored as raw markdown strings.
  }

  return { content: raw, attachments: [] };
}

function serializeDraft({ content, attachments, location, space, visibility, baseUpdateTime }: EditorDraft): string {
  return JSON.stringify({
    kind: STRUCTURED_CACHE_ENTRY_KIND,
    version: STRUCTURED_CACHE_ENTRY_VERSION,
    baseUpdateTime,
    location: location ? toJson(LocationSchema, location) : null,
    space,
    visibility,
    content,
    attachments: attachments.map((attachment) => toJson(AttachmentSchema, attachment)),
  });
}

function writeEntry(key: string, draft: EditorDraft): void {
  // The draft of an edit is kept even when empty: clearing a memo's text is an edit too.
  if (draft.baseUpdateTime !== undefined || draft.content.trim() || draft.attachments.length > 0 || draft.space) {
    localStorage.setItem(key, serializeDraft(draft));
  } else {
    localStorage.removeItem(key);
  }
}

export const cacheService = {
  /** The storage key for a draft: the user, then the identity-derived suffix (see `draftKeyFor`). */
  key: (username: string, draftKey?: string): string => {
    return `${username}-${draftKey || ""}`;
  },

  save: (key: string, draft: EditorDraft) => {
    const pendingSave = pendingSaves.get(key);
    if (pendingSave) {
      window.clearTimeout(pendingSave);
    }

    const timeoutId = window.setTimeout(() => {
      pendingSaves.delete(key);

      writeEntry(key, draft);
    }, CACHE_DEBOUNCE_DELAY);

    pendingSaves.set(key, timeoutId);
  },

  saveNow: (key: string, draft: EditorDraft) => {
    const pendingSave = pendingSaves.get(key);
    if (pendingSave) {
      window.clearTimeout(pendingSave);
      pendingSaves.delete(key);
    }

    writeEntry(key, draft);
  },

  load(key: string): string {
    const raw = localStorage.getItem(key);
    return raw ? deserializeDraft(raw).content : "";
  },

  /** Whether anything is stored under `key`. */
  has(key: string): boolean {
    return localStorage.getItem(key) !== null;
  },

  loadDraft(key: string): EditorDraft {
    const raw = localStorage.getItem(key);
    return raw ? deserializeDraft(raw) : { content: "", attachments: [] };
  },

  saveCursor(key: string, selection: EditorSelection, mode: EditorMode): void {
    cursors.set(key, { selection, mode });
  },

  /** The caret saved for `key`, unless it was taken in another editor mode. */
  loadCursor(key: string, mode: EditorMode): EditorSelection | undefined {
    const cursor = cursors.get(key);
    return cursor?.mode === mode ? cursor.selection : undefined;
  },

  clear(key: string): void {
    const pendingSave = pendingSaves.get(key);
    if (pendingSave) {
      window.clearTimeout(pendingSave);
      pendingSaves.delete(key);
    }

    localStorage.removeItem(key);
    cursors.delete(key);
  },

  clearAll(): void {
    for (const timeoutId of pendingSaves.values()) {
      window.clearTimeout(timeoutId);
    }
    pendingSaves.clear();
    cursors.clear();
  },
};
