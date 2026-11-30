import { create } from "@bufbuild/protobuf";
import { timestampDate, timestampFromDate } from "@bufbuild/protobuf/wkt";
import { isEqual } from "lodash-es";
import { getEditorReferenceRelations } from "@/components/MemoMetadata/Relation/relationHelpers";
import { draftFileId } from "@/lib/offline/drafts";
import type { QueuedFile } from "@/lib/offline/outbox";
import type { Attachment } from "@/types/proto/api/attachment_service_pb";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import { MemoSchema, Visibility } from "@/types/proto/api/memo_service_pb";
import type { EditorState } from "../state";
import type { LocalFile } from "../types/attachment";
import { orderAttachments } from "../utils/attachmentOrder";
import { buildUploadSpec, uploadService } from "./uploadService";

/**
 * Converts attachments to reference format for API requests.
 * The backend only needs the attachment name to link it to a memo.
 */
function toAttachmentReferences(attachments: Attachment[]): Attachment[] {
  return attachments.map((a) => create(AttachmentSchema, { name: a.name }));
}

/**
 * Adds uploaded attachments to the draft's. An upload that replaced an
 * attachment's content comes back under the same name and takes its place.
 */
export function mergeUploadedAttachments(attachments: Attachment[], uploaded: Attachment[]): Attachment[] {
  const byName = new Map(uploaded.map((attachment) => [attachment.name, attachment]));
  const merged = attachments.map((attachment) => byName.get(attachment.name) ?? attachment);
  const existing = new Set(attachments.map((attachment) => attachment.name));
  return [...merged, ...uploaded.filter((attachment) => !existing.has(attachment.name))];
}

/**
 * The fields the draft changed from `prevMemo`, the memo the edit started from, and their
 * new values. A field saved elsewhere since is not in the mask, so the save keeps it.
 */
function buildUpdateMask(
  prevMemo: Memo,
  state: EditorState,
  allAttachments: typeof state.metadata.attachments,
): { mask: Set<string>; patch: Partial<Memo> } {
  const mask = new Set<string>();
  // Only the fields in the mask: the caches show the patch until the server replies.
  const patch: Partial<Memo> = { name: prevMemo.name };

  if (!isEqual(state.content, prevMemo.content)) {
    mask.add("content");
    patch.content = state.content;
  }
  if (!isEqual(state.metadata.visibility, prevMemo.visibility)) {
    mask.add("visibility");
    patch.visibility = state.metadata.visibility;
  }
  // Placement and audience are validated together: a move always states the
  // audience it lands with, so a Space-only audience never follows it implicitly.
  if ((state.metadata.space || undefined) !== (prevMemo.space || undefined)) {
    mask.add("space");
    mask.add("visibility");
    patch.space = state.metadata.space ?? "";
    patch.visibility = state.metadata.visibility;
  }
  if (!isEqual(allAttachments, prevMemo.attachments)) {
    mask.add("attachments");
    patch.attachments = toAttachmentReferences(allAttachments);
  }
  const previousReferenceRelations = getEditorReferenceRelations(prevMemo.relations, prevMemo.name);
  const nextReferenceRelations = getEditorReferenceRelations(state.metadata.relations, prevMemo.name);
  if (!isEqual(nextReferenceRelations, previousReferenceRelations)) {
    mask.add("relations");
    patch.relations = nextReferenceRelations;
  }
  if (!isEqual(state.metadata.location, prevMemo.location)) {
    mask.add("location");
    patch.location = state.metadata.location;
  }

  // Auto-update timestamp if content changed
  if (["content", "attachments", "relations", "location"].some((key) => mask.has(key))) {
    mask.add("update_time");
  }

  // Handle custom timestamps
  if (state.timestamps.createTime) {
    const prevCreateTime = prevMemo.createTime ? timestampDate(prevMemo.createTime) : undefined;
    if (!isEqual(state.timestamps.createTime, prevCreateTime)) {
      mask.add("create_time");
      patch.createTime = timestampFromDate(state.timestamps.createTime);
    }
  }
  if (state.timestamps.updateTime) {
    const prevUpdateTime = prevMemo.updateTime ? timestampDate(prevMemo.updateTime) : undefined;
    if (!isEqual(state.timestamps.updateTime, prevUpdateTime)) {
      mask.add("update_time");
      patch.updateTime = timestampFromDate(state.timestamps.updateTime);
    }
  }

  if (state.drawingNeedsMemoUpdate) mask.add("update_time");
  return { mask, patch };
}

const SAVED_FIELDS = [
  ["content", "content"],
  ["visibility", "visibility"],
  ["space", "space"],
  ["attachments", "attachments"],
  ["relations", "relations"],
  ["location", "location"],
  ["create_time", "createTime"],
] as const;

/**
 * The memo a retry diffs against after an update landed: `base` with each field the update
 * saved as the server returned it. Other fields keep `base`'s value, so a field saved
 * elsewhere meanwhile is still not sent.
 */
function savedBase(base: Memo, saved: Memo, mask: Set<string>, patch: Partial<Memo>): Memo {
  const next: Memo = { ...base };
  for (const [path, field] of SAVED_FIELDS) {
    if (mask.has(path)) Object.assign(next, { [field]: saved[field] });
  }
  // Only a time the draft set is kept; a time the server stamped is not the draft's.
  if (patch.updateTime) next.updateTime = saved.updateTime;
  return next;
}

/**
 * The memo's own changes saved, but uploading an edited drawing over its attachment
 * failed afterwards. The edit stays in the draft, so saving again retries only it.
 */
export class DrawingNotSavedError extends Error {
  /** The memo as this save left it, for the retry to diff the draft against. */
  readonly base?: Memo;
  constructor(cause: unknown, base?: Memo) {
    super("The memo was saved, but an edited drawing was not", { cause });
    this.name = "DrawingNotSavedError";
    this.base = base;
  }
}

/** The file replacement landed; only the memo update needs another attempt. */
export class DrawingSavedError extends Error {
  /** The memo as this save left it, for the retry to diff the draft against. */
  readonly base?: Memo;
  constructor(cause: unknown, base?: Memo) {
    super("Drawing saved; memo update needs retry", { cause });
    this.base = base;
  }
}

/** The memo operations a save runs: the memo mutation hooks, so caches follow every save. */
export interface MemoSaveOperations {
  /** The memo as the server has it now, to diff the draft against. */
  getMemo: (name: string) => Promise<Memo>;
  updateMemo: (update: Partial<Memo>, updateMask: string[]) => Promise<Memo>;
  /**
   * Creates a memo, or a comment on `parent`. `files` are new files handed over with a memo
   * that will wait in the outbox: they upload from there, before the memo is created.
   */
  createMemo: (memo: Memo, parent?: string, files?: QueuedFile[]) => Promise<Memo>;
  /**
   * Whether a new memo will wait in the outbox. Its files are then kept with it and not
   * uploaded first, so it can be saved with the server unreachable.
   */
  canQueueMemo?: () => boolean;
  /** Whether this memo is itself still waiting in the outbox, so an edit rewrites it there. */
  isQueuedMemo?: (name: string) => boolean;
  /** Edits a memo that waits in the outbox, with any new files it gains. Nothing is sent. */
  updateQueuedMemo?: (update: Partial<Memo>, updateMask: string[], files: QueuedFile[]) => Promise<Memo>;
}

/** The attachment a queued file will become, named ahead of its upload so the memo can list it. */
function attachmentOf(file: QueuedFile): Attachment {
  return { ...(file.spec.attachment ?? create(AttachmentSchema)), name: `attachments/${file.id}`, size: file.spec.totalSize };
}

export const memoService = {
  async save(
    state: EditorState,
    options: {
      memoName?: string;
      parentMemoName?: string;
      /** The parent's Space: a comment is filed there when it takes the Space audience. */
      parentSpace?: string;
      space?: string;
      /**
       * The memo as the editing session started from. An edit sends only the fields the draft
       * changed from it, so a field saved elsewhere while the session was open is kept.
       * Without it, the draft is compared with the server's current copy.
       */
      baseMemo?: Memo;
      /** Runs as each local file finishes uploading, before the memo is saved. */
      onFileUploaded?: (localFile: LocalFile, attachment: Attachment) => void;
      /** Runs as a local file is queued in the outbox instead of uploaded. */
      onFileQueued?: (localFile: LocalFile, attachment: Attachment) => void;
    },
    operations: MemoSaveOperations,
  ): Promise<{
    memoName: string;
    hasChanges: boolean;
    moved?: boolean;
    createTime?: Memo["createTime"];
    updateTime?: Memo["updateTime"];
  }> {
    // 1. Upload new files first. Edits of saved drawings (`replaces`) upload over
    // their attachment, which is visible at once, so they wait until the memo
    // itself is saved: a refused save then leaves every saved drawing as it was.
    const additions = state.localFiles.filter((file) => !file.replaces);
    const replacements = state.localFiles.filter((file) => file.replaces);
    // A new memo or comment goes to the outbox and takes its new files along; they upload
    // from there. So does an edit of a memo that is itself still waiting there. An edit of a
    // saved memo, and a draft that replaces a saved drawing, still need the server now.
    const editsQueued = Boolean(options.memoName && operations.updateQueuedMemo && operations.isQueuedMemo?.(options.memoName));
    const queues = (editsQueued || !options.memoName) && replacements.length === 0 && (operations.canQueueMemo?.() ?? false);
    const queuedFiles: QueuedFile[] = queues
      ? await Promise.all(
          additions.map(async (file) => {
            // An image the text already refers to keeps the ID it was given there.
            const id = draftFileId(file.file, file.attachmentId);
            const queuedFile = { id, spec: await buildUploadSpec(file, id), blob: file.file };
            options.onFileQueued?.(file, attachmentOf(queuedFile));
            return queuedFile;
          }),
        )
      : [];
    const newAttachments = queues ? queuedFiles.map(attachmentOf) : await uploadService.uploadFiles(additions, options.onFileUploaded);
    // New files take the places the draft gave them among the saved ones.
    const uploadedByPreviewUrl = new Map(additions.map((file, index) => [file.previewUrl, newAttachments[index]]));
    let allAttachments = orderAttachments(
      mergeUploadedAttachments(state.metadata.attachments, newAttachments),
      uploadedByPreviewUrl,
      state.attachmentOrder,
    );

    // 2. Update existing memo
    if (options.memoName) {
      const prevMemo = await operations.getMemo(options.memoName);
      const base = options.baseMemo ?? prevMemo;
      const { mask, patch } = buildUpdateMask(base, state, allAttachments);
      // The Space audience is the one of the Space this editor shows. If the memo was moved
      // elsewhere meanwhile, the save names that Space, as a diff against the server's copy did.
      if (patch.visibility === Visibility.SPACE && (state.metadata.space || undefined) !== (prevMemo.space || undefined)) {
        mask.add("space");
        patch.space = state.metadata.space ?? "";
      }

      // A memo still in the outbox is rewritten there. It keeps each attachment's details,
      // which its card shows until the server has the memo.
      if (editsQueued && queues && operations.updateQueuedMemo) {
        if (mask.size === 0) {
          return { memoName: prevMemo.name, hasChanges: false, createTime: prevMemo.createTime, updateTime: prevMemo.updateTime };
        }
        if (mask.has("attachments")) patch.attachments = allAttachments;
        const memo = await operations.updateQueuedMemo(patch, Array.from(mask), queuedFiles);
        return { memoName: memo.name, hasChanges: true, createTime: memo.createTime, updateTime: memo.updateTime };
      }

      if (mask.size === 0 && replacements.length === 0) {
        return { memoName: prevMemo.name, hasChanges: false, createTime: prevMemo.createTime, updateTime: prevMemo.updateTime };
      }

      let memo = mask.size > 0 ? await operations.updateMemo(patch, Array.from(mask)) : prevMemo;
      if (replacements.length > 0) {
        // The session stays open after a drawing error, so a retry diffs against what landed.
        let landed = mask.size > 0 ? savedBase(base, memo, mask, patch) : base;
        try {
          const replaced = await uploadService.uploadFiles(replacements, options.onFileUploaded);
          landed = { ...landed, attachments: mergeUploadedAttachments(landed.attachments, replaced) };
        } catch (error) {
          // With nothing else to save, the save simply failed; otherwise say what did land.
          throw mask.size > 0 ? new DrawingNotSavedError(error, landed) : error;
        }
        // A new drawing is an edit of the memo: stamp it, keeping a custom time the draft sets.
        // The update returns the memo with its replaced files, which refreshes every cached copy;
        // it sends no attachment list, so one added elsewhere meanwhile stays.
        try {
          memo = await operations.updateMemo({ name: memo.name, updateTime: patch.updateTime }, ["update_time"]);
        } catch (error) {
          throw new DrawingSavedError(error, landed);
        }
      }
      return {
        memoName: memo.name,
        hasChanges: true,
        moved: mask.has("space"),
        createTime: memo.createTime,
        updateTime: memo.updateTime,
      };
    }

    // 3. Create new memo or comment. Its attachments are not visible to anyone
    // until it exists, so replacements land before it is created; a failure then
    // never leaves a created memo behind for a retry to duplicate.
    if (replacements.length > 0) {
      allAttachments = mergeUploadedAttachments(allAttachments, await uploadService.uploadFiles(replacements, options.onFileUploaded));
    }
    const memoData = create(MemoSchema, {
      content: state.content,
      visibility: state.metadata.visibility,
      // A queued memo keeps each attachment's name, type and size so its card can show them
      // before the server has it; the outbox sends names only.
      attachments: queues ? allAttachments : toAttachmentReferences(allAttachments),
      relations: state.metadata.relations,
      location: state.metadata.location,
      createTime: state.timestamps.createTime ? timestampFromDate(state.timestamps.createTime) : undefined,
      updateTime: state.timestamps.updateTime ? timestampFromDate(state.timestamps.updateTime) : undefined,
      // A comment is placed only to carry the Space audience, and then in its parent's Space.
      space: options.parentMemoName
        ? state.metadata.visibility === Visibility.SPACE
          ? options.parentSpace
          : undefined
        : (options.space ?? state.metadata.space),
    });

    const memo = await operations.createMemo(memoData, options.parentMemoName, queuedFiles);
    return { memoName: memo.name, hasChanges: true, createTime: memo.createTime, updateTime: memo.updateTime };
  },

  /**
   * Build the INIT_MEMO payload from an already-loaded Memo entity (no network
   * request). Returns only the fields the reducer's INIT_MEMO case consumes —
   * UI state (mode, loading flags, …) is owned by the reducer, not by memos.
   */
  fromMemo(memo: Memo): Pick<EditorState, "content" | "metadata" | "timestamps"> {
    return {
      content: memo.content,
      metadata: {
        visibility: memo.visibility,
        space: memo.space || undefined,
        attachments: memo.attachments,
        relations: memo.relations,
        location: memo.location,
      },
      timestamps: {
        createTime: memo.createTime ? timestampDate(memo.createTime) : undefined,
        updateTime: memo.updateTime ? timestampDate(memo.updateTime) : undefined,
      },
    };
  },
};
