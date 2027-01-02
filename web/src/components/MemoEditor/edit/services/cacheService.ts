import { fromJson, type JsonValue, toJson } from "@bufbuild/protobuf";
import type { EditorMode } from "@usememos/editor";
import {
  claimDraftRevision,
  clearDrafts,
  type DraftRevisionClaim,
  draftFileId,
  draftKeys,
  invalidateDraftRevisions,
  isDraftKeyForUser,
  latestDraftRevision,
  readDraft,
  type StoredFileBytes,
  writeDraft,
} from "@/lib/offline/drafts";
import { showErrorToast } from "@/lib/toast";
import { type Attachment, AttachmentSchema, MotionMediaSchema } from "@/types/proto/api/attachment_service_pb";

import { type Location, LocationSchema, type MemoRelation, MemoRelationSchema, Visibility } from "@/types/proto/api/memo_service_pb";
import { translate } from "@/utils/i18n";
import type { LocalFile } from "../types/attachment";
import type { EditorSelection } from "../types/editorController";
import { mediaMetadataService } from "./mediaMetadataService";

export const CACHE_DEBOUNCE_DELAY = 500;

const pendingSaves = new Map<string, { timer: number; draft: EditorDraft; revision: number }>();
// A selection's shape depends on the editor mode it was taken in, so each one keeps its mode.
const cursors = new Map<string, { selection: EditorSelection; mode: EditorMode }>();
const STRUCTURED_CACHE_ENTRY_KIND = "memos.editor-cache";
const STRUCTURED_CACHE_ENTRY_VERSION = 4;

interface FileDescriptor {
  id: string;
  name: string;
  lastModified: number;
  origin?: LocalFile["origin"];
  audioMeta?: LocalFile["audioMeta"];
  motionMedia?: JsonValue;
  extractMetadata: boolean;
  replaces?: string;
  attachmentId?: string;
}

const writes = new Map<string, Promise<void>>();
const warned = new Set<string>();
let signingOut = false;

function warn(key: string) {
  if (warned.has(key)) return;
  warned.add(key);
  showErrorToast(translate("offline.draft-incomplete"));
}

export interface EditorDraft {
  content: string;
  attachments: Attachment[];
  localFiles?: LocalFile[];
  attachmentOrder?: string[];
  relations?: MemoRelation[];
  /** null overrides a selected calendar day with the time of saving. */
  createTime?: Date | null;
  updateTime?: Date;
  drawingNeedsMemoUpdate?: boolean;
  /** Undefined on the draft of an edit that left the audience alone; null remembers a memo taken out of its Space. */
  space?: string | null;
  visibility?: Visibility;
  /** Undefined for legacy drafts; null explicitly remembers a removed location. */
  location?: Location | null;
  /**
   * Only on the draft of an edit: the memo's update time when the edit began, as an ISO
   * string. A different time on the memo later means it was saved again in between.
   */
  baseUpdateTime?: string;
  /** Only on the draft of an edit: what the edit did not change, to be taken from the memo when the draft is restored. */
  untouched?: ("attachments" | "relations" | "location")[];
}

function restoreFiles(descriptors: FileDescriptor[], bytes: Map<string, StoredFileBytes>, createUrl: (file: File) => string) {
  const previews = new Map<string, string>();
  const localFiles: LocalFile[] = [];
  for (const descriptor of descriptors) {
    const stored = bytes.get(descriptor.id);
    if (!stored) continue;
    const { name, lastModified, origin, audioMeta, attachmentId, replaces, motionMedia } = descriptor;
    const file = new File([stored.data], name, { type: stored.type, lastModified });
    draftFileId(file, descriptor.id);
    const previewUrl = createUrl(file);
    previews.set(descriptor.id, previewUrl);
    localFiles.push({
      file,
      previewUrl,
      origin,
      audioMeta,
      attachmentId,
      replaces,
      motionMedia: motionMedia ? fromJson(MotionMediaSchema, motionMedia) : undefined,
      mediaMetadata: descriptor.extractMetadata ? mediaMetadataService.extract(file) : undefined,
    });
  }
  return { localFiles, previews };
}

function deserializeDraft(raw: string, bytes = new Map<string, StoredFileBytes>(), createUrl = URL.createObjectURL, key = ""): EditorDraft {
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
      untouched?: EditorDraft["untouched"];
      files?: FileDescriptor[];
      attachmentOrder?: string[];
      relations?: JsonValue[];
      createTime?: number | null;
      updateTime?: number;
      drawingNeedsMemoUpdate?: boolean;
    };
    if (parsed.kind === STRUCTURED_CACHE_ENTRY_KIND && parsed.version === 1 && typeof parsed.content === "string") {
      return { content: parsed.content, attachments: [] };
    }
    if (
      parsed.kind === STRUCTURED_CACHE_ENTRY_KIND &&
      (parsed.version === 2 || parsed.version === 3 || parsed.version === STRUCTURED_CACHE_ENTRY_VERSION) &&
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
      if (parsed.version !== 2) {
        location = null;
        if (parsed.location) {
          try {
            location = fromJson(LocationSchema, parsed.location as JsonValue, { ignoreUnknownFields: true });
          } catch {
            /* Ignore malformed metadata. */
          }
        }
      }
      const space =
        parsed.space === null || (typeof parsed.space === "string" && parsed.space.startsWith("spaces/")) ? parsed.space : undefined;
      const visibility = [Visibility.PRIVATE, Visibility.PROTECTED, Visibility.PUBLIC, Visibility.SPACE].includes(
        parsed.visibility as Visibility,
      )
        ? (parsed.visibility as Visibility)
        : undefined;
      const baseUpdateTime = typeof parsed.baseUpdateTime === "string" ? parsed.baseUpdateTime : undefined;
      const extra: Partial<EditorDraft> = {};
      if (parsed.version === STRUCTURED_CACHE_ENTRY_VERSION) {
        try {
          if (parsed.createTime === null) extra.createTime = null;
          else if (typeof parsed.createTime === "number") extra.createTime = new Date(parsed.createTime);
          if (typeof parsed.updateTime === "number") extra.updateTime = new Date(parsed.updateTime);
          if (parsed.drawingNeedsMemoUpdate) extra.drawingNeedsMemoUpdate = true;
          extra.relations = parsed.relations?.map((value) => fromJson(MemoRelationSchema, value, { ignoreUnknownFields: true }));
          const descriptors = parsed.files ?? [];
          const { localFiles, previews } = restoreFiles(descriptors, bytes, createUrl);
          extra.localFiles = localFiles;
          extra.attachmentOrder = parsed.attachmentOrder?.map((id) => previews.get(id) ?? id);
          if (descriptors.length !== localFiles.length) warn(key);
        } catch {
          warn(key);
        }
      }
      return {
        ...extra,
        content: parsed.content,
        attachments,
        ...(location !== undefined ? { location } : {}),
        space,
        visibility,
        ...(baseUpdateTime !== undefined ? { baseUpdateTime } : {}),
        ...(parsed.untouched ? { untouched: parsed.untouched } : {}),
      };
    }
  } catch {
    // Drafts have historically been stored as raw markdown strings.
  }

  return { content: raw, attachments: [] };
}

function serializeDraft(draft: EditorDraft, files: Map<string, File>): string {
  const { content, attachments, location, space, visibility, baseUpdateTime, untouched } = draft;
  const ids = new Map<string, string>();
  const descriptors = draft.localFiles?.map(
    ({ file, previewUrl, origin, audioMeta, motionMedia, mediaMetadata, replaces, attachmentId }) => {
      const id = draftFileId(file, attachmentId);
      ids.set(previewUrl, id);
      files.set(id, file);
      return {
        id,
        name: file.name,
        lastModified: file.lastModified,
        origin,
        audioMeta,
        replaces,
        attachmentId,
        motionMedia: motionMedia && toJson(MotionMediaSchema, motionMedia),
        extractMetadata: Boolean(mediaMetadata),
      } satisfies FileDescriptor;
    },
  );
  return JSON.stringify({
    kind: STRUCTURED_CACHE_ENTRY_KIND,
    version: STRUCTURED_CACHE_ENTRY_VERSION,
    baseUpdateTime,
    untouched,
    location: location ? toJson(LocationSchema, location) : null,
    space,
    visibility,
    content,
    attachments: attachments.map((attachment) => toJson(AttachmentSchema, attachment)),
    files: descriptors,
    attachmentOrder: draft.attachmentOrder?.map((key) => ids.get(key) ?? key),
    relations: draft.relations?.map((relation) => toJson(MemoRelationSchema, relation)),
    createTime: draft.createTime === null ? null : draft.createTime?.getTime(),
    updateTime: draft.updateTime?.getTime(),
    drawingNeedsMemoUpdate: draft.drawingNeedsMemoUpdate,
  });
}

function cancelTimer(key: string) {
  window.clearTimeout(pendingSaves.get(key)?.timer);
  pendingSaves.delete(key);
}

function fallback(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

// The page can disappear before IndexedDB commits. Leave a synchronous checkpoint of the
// latest Markdown and file references until the corresponding transaction has finished.
function writeEntry(key: string, draft?: EditorDraft, revision: DraftRevisionClaim = claimDraftRevision(key)): void {
  if (signingOut) return;
  const files = new Map<string, File>();
  const keep =
    draft &&
    (draft.baseUpdateTime !== undefined ||
      draft.content.trim() ||
      draft.attachments.length ||
      draft.localFiles?.length ||
      draft.relations?.length ||
      draft.space ||
      draft.location ||
      draft.createTime !== undefined ||
      draft.updateTime);
  const raw = keep ? serializeDraft(draft, files) : undefined;
  const available = typeof indexedDB !== "undefined";
  // A stale debounced flush must not replace a newer checkpoint from another tab.
  if (typeof revision === "number" && latestDraftRevision(key) !== revision) return;
  // An empty checkpoint masks the old draft if the page closes during a discard.
  const checkpoint = raw ?? (available ? "" : undefined);
  try {
    if (checkpoint !== undefined) localStorage.setItem(key, checkpoint);
    else localStorage.removeItem(key);
  } catch {
    if (!available) warn(key);
  }
  if (!available) {
    if (files.size) warn(key);
    return;
  }
  // The revision was reserved when the request was made, before any earlier write finishes,
  // so a later save or discard in another tab can still win.
  // Reading the files is asynchronous. A later discard or save must always win.
  const pending = (writes.get(key) ?? Promise.resolve())
    .then(() => writeDraft(key, raw, files, revision))
    .then((applied) => {
      if (writes.get(key) !== pending) return;
      if (applied) warned.delete(key);
      if (fallback(key) === checkpoint) localStorage.removeItem(key);
    })
    .catch(() => warn(key))
    .finally(() => {
      if (writes.get(key) === pending) writes.delete(key);
    });
  writes.set(key, pending);
}

export const cacheService = {
  /** The storage key for a draft: the user, then the identity-derived suffix (see `draftKeyFor`). */
  key: (username: string, draftKey?: string): string => {
    return `${username}-${draftKey || ""}`;
  },

  save: (key: string, draft: EditorDraft) => {
    cancelTimer(key);
    const revision = claimDraftRevision(key);
    // Without a shared synchronous revision we cannot tell on pagehide whether
    // another tab has saved since. Checkpoint now, while this edit is current.
    if (typeof revision !== "number") return writeEntry(key, draft, revision);
    const timer = window.setTimeout(() => cacheService.flush(key), CACHE_DEBOUNCE_DELAY);
    pendingSaves.set(key, { timer, draft, revision });
  },

  // Flush only an outstanding change. Rewriting an idle editor on pagehide can
  // replace a newer draft from another tab or resurrect an already saved memo.
  flush(key: string) {
    const pending = pendingSaves.get(key);
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingSaves.delete(key);
    writeEntry(key, pending.draft, pending.revision);
  },

  saveNow: (key: string, draft: EditorDraft) => {
    cancelTimer(key);
    writeEntry(key, draft, claimDraftRevision(key));
  },

  async restore(key: string, createUrl: (file: File) => string): Promise<EditorDraft | undefined> {
    await writes.get(key);
    const checkpoint = fallback(key);
    try {
      const stored = await readDraft(key);
      const raw = checkpoint ?? stored.raw;
      return raw ? deserializeDraft(raw, stored.files, createUrl, key) : undefined;
    } catch {
      warn(key);
      return checkpoint ? deserializeDraft(checkpoint, undefined, createUrl, key) : undefined;
    }
  },

  load(key: string): string {
    const raw = fallback(key);
    return raw ? deserializeDraft(raw).content : "";
  },

  /** Whether a synchronous checkpoint or a legacy draft exists. */
  has(key: string): boolean {
    return Boolean(fallback(key));
  },

  loadDraft(key: string): EditorDraft {
    const raw = fallback(key);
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
    cancelTimer(key);
    writeEntry(key, undefined, claimDraftRevision(key));
    cursors.delete(key);
  },

  async countForSignOut(user: string) {
    const keys = new Set([...pendingSaves.keys()].filter((key) => isDraftKeyForUser(key, user)));
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && isDraftKeyForUser(key, user) && fallback(key)) keys.add(key);
      }
    } catch {
      // Storage may be unavailable even when IndexedDB works.
    }
    if (typeof indexedDB !== "undefined") {
      for (const key of await draftKeys(user).catch(() => [])) {
        if (fallback(key) !== "") keys.add(key);
      }
    }
    return keys.size;
  },

  async discardOnSignOut(user: string) {
    signingOut = true;
    cacheService.clearAll();
    await Promise.all(writes.values());
    const cutoffs = invalidateDraftRevisions(user);
    if (typeof indexedDB !== "undefined") await clearDrafts(user, cutoffs);
    try {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && isDraftKeyForUser(key, user)) keys.push(key);
      }
      for (const key of keys) localStorage.removeItem(key);
    } catch {
      // Storage may be unavailable even when IndexedDB works.
    }
  },

  clearAll(): void {
    for (const { timer } of pendingSaves.values()) {
      window.clearTimeout(timer);
    }
    pendingSaves.clear();
    cursors.clear();
  },
};
