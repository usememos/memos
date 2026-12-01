import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { memoNamePrefix } from "@/lib/resource-names";
import { type UploadAttachmentSpec, UploadAttachmentSpecSchema } from "@/types/proto/api/attachment_service_pb";
import { State } from "@/types/proto/api/common_pb";
import { type CreateMemoRequest, CreateMemoRequestSchema, type Memo, MemoSchema } from "@/types/proto/api/memo_service_pb";
import { OUTBOX_FILES_STORE, OUTBOX_STORE, patchInStore, withStore, withTransaction } from "./db";
import { newResourceId } from "./ids";
import { releaseAllPendingFiles, releasePendingFile, setPendingFile } from "./pending-files";

/**
 * The outbox: memos written in the browser that the server does not have yet. A memo is
 * written here before any network call, so a dead connection, a reload or a crash cannot
 * lose it, and is removed only once the server has confirmed it.
 */

/** `queued` waits to be sent. `rejected` was refused by the server and waits for the user. */
export type OutboxState = "queued" | "rejected" | "discarded";

export interface OutboxError {
  /** The Connect code of the refusal. */
  code: number;
  message: string;
}

/**
 * `stored`: the bytes wait in the browser. `started`: an upload began, so it may have
 * finished without its reply arriving. `uploaded`: the server has the file.
 */
export type OutboxFileState = "stored" | "started" | "uploaded";

/** A file that belongs to an unsent memo. Its bytes are stored apart, under the same ID. */
export interface OutboxFile {
  /** The attachment's ID, made in the browser. Its name will be `attachments/<id>`. */
  id: string;
  /** The UploadAttachmentSpec, in binary: the name, type and metadata the upload starts with. */
  spec: Uint8Array;
  size: number;
  state: OutboxFileState;
}

/** A file handed to the outbox together with a memo. */
export interface QueuedFile {
  id: string;
  spec: UploadAttachmentSpec;
  blob: Blob;
}

/** A stored file's bytes. An ArrayBuffer, because not every browser stores a Blob reliably. */
interface StoredFileBytes {
  id: string;
  data: ArrayBuffer;
  type: string;
  storedAt: number;
}

// Bytes are written just before the record that points at them, possibly by another tab,
// so only bytes that have been unreferenced for this long count as left behind.
const ORPHAN_AGE_MS = 60 * 60 * 1000;

/** One unsent memo, as stored. */
export interface OutboxRecord {
  /** The memo's ID, made in the browser. Its name will be `memos/<id>`. */
  id: string;
  /** The user who wrote it, as a resource name. Only that user sees or sends it. */
  user: string;
  /** Send order: lower goes first. */
  order: number;
  /** The CreateMemoRequest, in binary so it survives schema changes. */
  request: Uint8Array;
  /** Set durably before the first create can reach the server. */
  createStarted?: boolean;
  /** Fields edited after that point. Absent on records from older versions. */
  editedPaths?: string[];
  /** An explicit discard of a create that may already exist on the server. */
  discardedAt?: number;
  discardCheckedAt?: number;
  createdAt: number;
  state: OutboxState;
  /** Attempts that ended in an unclear failure. */
  attempts: number;
  lastError?: OutboxError;
  /** New files the memo carries, uploaded before the memo is created. */
  files?: OutboxFile[];
  /** For a comment: the name of the memo it comments on, which must exist before it is sent. */
  parent?: string;
}

/** An outbox record as the interface shows it. */
export interface OutboxItem {
  record: OutboxRecord;
  /** The memo as it will look once created, for cards and the detail page. */
  memo: Memo;
}

const CHANNEL_NAME = "memos-outbox";

let records: OutboxRecord[] = [];
let currentUser: string | undefined;
let available = false;
let loading: Promise<void> | undefined;
let lastOrder = 0;
let snapshot: OutboxItem[] = [];
const listeners = new Set<() => void>();
/** Called after another tab changed the outbox, with the IDs of this user's records it removed. */
const elsewhereListeners = new Set<(removed: string[]) => void>();
const memoCache = new Map<string, { request: Uint8Array; memo: Memo }>();
let channel: BroadcastChannel | null | undefined;

/** The resource name a queued memo will have, from the ID it was given here. */
export const memoNameOf = (id: string) => `${memoNamePrefix}${id}`;
/** The resource name a queued file will have, from the ID it was given here. */
export const attachmentNameOf = (id: string) => `attachments/${id}`;
/** Files whose local bytes are already available as a URL. */
const shownFiles = new Set<string>();

/** The create request a record holds. */
export function decodeOutboxRequest(record: OutboxRecord): CreateMemoRequest {
  return fromBinary(CreateMemoRequestSchema, record.request);
}

/** The memo an outbox record will become, with the name and author it will have. */
function buildPendingMemo(record: OutboxRecord): Memo {
  const cached = memoCache.get(record.id);
  if (cached && cached.request === record.request) return cached.memo;
  const source = decodeOutboxRequest(record).memo ?? create(MemoSchema);
  const writtenAt = timestampFromDate(new Date(record.createdAt));
  const memo: Memo = {
    ...source,
    name: memoNameOf(record.id),
    creator: record.user,
    state: State.NORMAL,
    createTime: source.createTime ?? writtenAt,
    updateTime: source.updateTime ?? source.createTime ?? writtenAt,
  };
  memoCache.set(record.id, { request: record.request, memo });
  return memo;
}

function rebuildSnapshot() {
  snapshot = records
    .filter((record) => record.user === currentUser && !record.discardedAt)
    .map((record) => ({ record, memo: buildPendingMemo(record) }));
  for (const listener of listeners) listener();
}

function getChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
    // Another tab changed the outbox: read it again so every tab shows the same thing.
    channel.onmessage = () => void reloadOutbox(true);
  } catch {
    channel = null;
  }
  return channel;
}

async function readAll(): Promise<OutboxRecord[]> {
  const all = (await withStore<OutboxRecord[]>(OUTBOX_STORE, "readonly", (store) => store.getAll())) ?? [];
  return all.sort((a, b) => a.order - b.order);
}

/**
 * Reads the outbox from the database. `elsewhere` says another tab changed it: what that tab
 * removed is let go of here too, and the app is told, because a memo the other tab sent is
 * in that tab's caches and not in this one's.
 */
async function reloadOutbox(elsewhere = false) {
  const before = records;
  try {
    records = await readAll();
    available = true;
  } catch {
    available = false;
  }
  lastOrder = Math.max(lastOrder, ...records.map((record) => record.order));
  const still = new Set(records.filter((record) => !record.discardedAt).map((record) => record.id));
  const removed = elsewhere && available ? before.filter((record) => !record.discardedAt && !still.has(record.id)) : [];
  for (const record of removed) {
    forgetFiles(record);
    memoCache.delete(record.id);
  }
  rebuildSnapshot();
  void showCurrentUserFiles();
  if (!available) return;
  void removeOrphanedFiles(records);
  // Here, once the records are read: when the user is set the outbox has usually not loaded yet.
  if (currentUser) void purgeOtherUsers().catch(() => undefined);
  if (elsewhere) {
    const mine = removed.filter((record) => record.user === currentUser).map((record) => record.id);
    for (const listener of elsewhereListeners) listener(mine);
  }
}

/**
 * Deletes stored bytes that none of `current` points at, left by a crash between two writes.
 * Only the keys are listed; a file's bytes are read only when nothing refers to it.
 */
async function removeOrphanedFiles(current: OutboxRecord[]) {
  try {
    const stored = (await withStore<IDBValidKey[]>(OUTBOX_FILES_STORE, "readonly", (store) => store.getAllKeys())) ?? [];
    const referenced = new Set<IDBValidKey>(current.flatMap((record) => (record.files ?? []).map((file) => file.id)));
    const cutoff = Date.now() - ORPHAN_AGE_MS;
    for (const id of stored) {
      if (referenced.has(id)) continue;
      const file = await withStore<StoredFileBytes | undefined>(OUTBOX_FILES_STORE, "readonly", (store) => store.get(id));
      if (file && file.storedAt < cutoff) await withStore(OUTBOX_FILES_STORE, "readwrite", (store) => store.delete(id));
    }
  } catch {
    // Cleaning up is best effort.
  }
}

/** A blob's bytes. FileReader covers the environments whose Blob has no arrayBuffer(). */
function readBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file"));
    reader.readAsArrayBuffer(blob);
  });
}

/** Reads the bytes of one stored file. Undefined when they are gone. */
export async function readOutboxFile(id: string): Promise<Blob | undefined> {
  const stored = await withStore<StoredFileBytes | undefined>(OUTBOX_FILES_STORE, "readonly", (store) => store.get(id));
  return stored ? new Blob([stored.data], { type: stored.type }) : undefined;
}

/**
 * Makes the current user's unsent files showable after a page load: reads their bytes and
 * hands them out as local URLs. The memos are rebuilt afterwards so their cards draw again.
 */
async function showCurrentUserFiles() {
  const user = currentUser;
  let shown = false;
  for (const record of records) {
    if (record.user !== user) continue;
    for (const file of record.files ?? []) {
      if (shownFiles.has(file.id)) continue;
      try {
        const blob = await readOutboxFile(file.id);
        // The record may have been sent, discarded or edited while the bytes were being read,
        // and an edit may have dropped this very file.
        const current = getOutboxRecord(record.id);
        const stillListed = current !== undefined && current.user === currentUser && current.files?.some((listed) => listed.id === file.id);
        if (!blob || !stillListed || shownFiles.has(file.id)) continue;
        setPendingFile(attachmentNameOf(file.id), blob);
        shownFiles.add(file.id);
        memoCache.delete(record.id);
        shown = true;
      } catch {
        // The card shows a broken file; the memo can still be sent or discarded.
      }
    }
  }
  if (shown && user === currentUser) rebuildSnapshot();
}

function forgetFiles(record: OutboxRecord) {
  for (const file of record.files ?? []) {
    releasePendingFile(attachmentNameOf(file.id));
    shownFiles.delete(file.id);
  }
}

/** Takes a record that is now stored into memory, redraws, and tells the other tabs. */
function adoptRecord(record: OutboxRecord) {
  const index = records.findIndex((existing) => existing.id === record.id);
  records = index < 0 ? [...records, record] : records.map((existing) => (existing.id === record.id ? record : existing));
  records.sort((a, b) => a.order - b.order);
  rebuildSnapshot();
  getChannel()?.postMessage("changed");
}

async function writeRecord(record: OutboxRecord) {
  await withStore(OUTBOX_STORE, "readwrite", (store) => store.put(record));
  adoptRecord(record);
}

/**
 * Changes a stored record in one transaction, starting from what the database holds and not
 * from this tab's copy. Another tab may have edited the memo since this tab last read it,
 * and a status written over that edit would undo it. `patch` returns undefined to leave the
 * record alone. Resolves with the record as written, or undefined when nothing was.
 */
async function patchRecord(id: string, patch: (stored: OutboxRecord) => OutboxRecord | undefined): Promise<OutboxRecord | undefined> {
  const next = await patchInStore<OutboxRecord>(OUTBOX_STORE, id, patch);
  if (next) adoptRecord(next);
  return next;
}

/** Whether two stored requests are the same bytes, which is to say the same revision of a memo. */
export const sameRequest = (left: Uint8Array, right: Uint8Array) =>
  left.length === right.length && left.every((byte, index) => byte === right[index]);

/**
 * Reads the outbox from the database. Until it resolves, the outbox counts as unavailable.
 * A load that could not read the database, because another tab blocked it for a moment, is
 * not remembered: the next call reads again.
 */
export function loadOutbox(): Promise<void> {
  loading ??= reloadOutbox().then(() => {
    getChannel();
    if (!available) loading = undefined;
  });
  return loading;
}

/**
 * False when the browser cannot keep the outbox (no IndexedDB, or blocked in a private
 * window). A create then goes straight to the server, as it did before the outbox existed.
 */
export const isOutboxAvailable = () => available;

/** Whose items are shown and sent. Items of other users stay stored and hidden. */
export function setOutboxUser(user: string | undefined) {
  if (currentUser === user) return;
  currentUser = user;
  rebuildSnapshot();
  void showCurrentUserFiles();
  if (user) void purgeOtherUsers().catch(() => undefined);
}

export const getOutboxUser = () => currentUser;

export function subscribeOutbox(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Calls `listener` after another tab changed the outbox, with the IDs of the current user's
 * memos that tab sent or discarded. Returns a cleanup.
 */
export function subscribeOutboxElsewhere(listener: (removed: string[]) => void): () => void {
  elsewhereListeners.add(listener);
  return () => {
    elsewhereListeners.delete(listener);
  };
}

/** The current user's unsent items, oldest first. The array is replaced on every change. */
export const getOutboxItems = (): OutboxItem[] => snapshot;

/** The unsent memo with this resource name, if the current user has one. */
export function getPendingMemo(name: string): Memo | undefined {
  return snapshot.find((item) => item.memo.name === name)?.memo;
}

/** The outbox record behind a memo name, if that memo is still waiting here. */
const recordNamed = (name: string | undefined) => (name ? records.find((record) => memoNameOf(record.id) === name) : undefined);

/**
 * A comment whose parent the server refused cannot be sent: its parent does not exist. It
 * waits until the parent is fixed, retried or discarded. A parent that is merely queued is
 * older, so it goes first by order alone.
 */
const isHeld = (record: OutboxRecord) => recordNamed(record.parent)?.state === "rejected";

/** Whether a new memo can wait in the outbox: there is a database, and a user to keep it for. */
export const canQueueMemo = (): boolean => available && Boolean(currentUser);

/** The next record to send: the oldest queued one of the current user that is not held. */
export function nextQueuedRecord(): OutboxRecord | undefined {
  return records.find((record) => {
    if (record.user !== currentUser) return false;
    if (record.discardedAt) return !record.discardCheckedAt || Date.now() - record.discardCheckedAt >= 60 * 60 * 1000;
    return record.state === "queued" && !isHeld(record);
  });
}

/**
 * Stores a memo to be created and returns it as it will look. Resolves once the write is
 * durable. The request gets its ID here, and the time it was written, so the memo keeps
 * that time however long it waits.
 */
export async function enqueueMemo(request: CreateMemoRequest, user: string, files: QueuedFile[] = []): Promise<Memo> {
  const now = Date.now();
  const id = request.memoId || newResourceId();
  const writtenAt = timestampFromDate(new Date(now));
  const memo = request.memo ?? create(MemoSchema);
  const stamped = create(CreateMemoRequestSchema, {
    memoId: id,
    memo: { ...memo, createTime: memo.createTime ?? writtenAt, updateTime: memo.updateTime ?? memo.createTime ?? writtenAt },
  });
  lastOrder = Math.max(lastOrder + 1, now);
  const record: OutboxRecord = {
    id,
    user,
    order: lastOrder,
    request: toBinary(CreateMemoRequestSchema, stamped),
    createdAt: now,
    editedPaths: [],
    state: "queued",
    attempts: 0,
  };
  if (memo.parent) record.parent = memo.parent;
  if (files.length > 0) record.files = await storeFiles(files, now);
  try {
    await writeRecord(record);
  } catch (error) {
    // No memo owns the files: stop showing them. Their bytes are removed as left behind.
    forgetFiles(record);
    throw error;
  }
  requestPersistentStorage();
  return buildPendingMemo(record);
}

/**
 * Stores the bytes of files handed over with a memo and makes them showable. The bytes go
 * in before the record that points at them. A crash in between leaves bytes nothing refers
 * to, which a later load removes.
 */
async function storeFiles(files: QueuedFile[], now: number): Promise<OutboxFile[]> {
  try {
    for (const file of files) {
      const stored: StoredFileBytes = { id: file.id, data: await readBytes(file.blob), type: file.blob.type, storedAt: now };
      await withStore(OUTBOX_FILES_STORE, "readwrite", (store) => store.put(stored));
      // Shown before the record is written, so the card that record brings never draws without them.
      setPendingFile(attachmentNameOf(file.id), file.blob);
      shownFiles.add(file.id);
    }
  } catch (error) {
    // One file could not be stored, so the memo will not be: take back the ones already shown.
    for (const file of files) {
      releasePendingFile(attachmentNameOf(file.id));
      shownFiles.delete(file.id);
    }
    throw error;
  }
  return files.map((file) => ({
    id: file.id,
    spec: toBinary(UploadAttachmentSpecSchema, file.spec),
    size: file.blob.size,
    state: "stored",
  }));
}

let persistenceRequested = false;

/**
 * Asks the browser not to evict this site's storage, once, when the first memo is queued:
 * the outbox is the only place that holds something the server does not have. A browser
 * may decline, and some never ask the user; nothing depends on the answer.
 */
function requestPersistentStorage() {
  if (persistenceRequested) return;
  persistenceRequested = true;
  try {
    void navigator.storage?.persist?.().catch(() => undefined);
  } catch {
    // Not supported here.
  }
}

/** The update-mask paths a queued memo can be edited through, and the field each one sets. */
const FIELD_OF_PATH: Record<string, keyof Memo> = {
  content: "content",
  visibility: "visibility",
  space: "space",
  pinned: "pinned",
  location: "location",
  attachments: "attachments",
  relations: "relations",
  create_time: "createTime",
  update_time: "updateTime",
};

/**
 * Edits a memo that is still waiting here. Nothing is sent: the stored request is rewritten,
 * as if the memo had been written this way. `update` and `paths` are what an UpdateMemo
 * call would carry. Files no longer listed are dropped with their bytes, `files` are added,
 * and a memo the server had refused goes back in the queue.
 */
export async function updateQueuedMemo(
  id: string,
  update: Partial<Memo>,
  paths: string[],
  files: QueuedFile[] = [],
): Promise<Memo | undefined> {
  const cached = getOutboxRecord(id);
  if (!cached) return undefined;
  const added = await storeFiles(files, Date.now());

  /** The record after the edit, and the files the edit drops. Worked out from the record as stored. */
  const edit = (stored: OutboxRecord) => {
    const request = decodeOutboxRequest(stored);
    const memo: Memo = { ...(request.memo ?? create(MemoSchema)) };
    const fields = memo as unknown as Record<string, unknown>;
    for (const path of paths) {
      const field = FIELD_OF_PATH[path];
      if (!field) continue;
      const value = (update as Record<string, unknown>)[field];
      // A cleared text field is the empty string in a message, never undefined.
      fields[field] = value === undefined && typeof fields[field] === "string" ? "" : value;
    }
    const listed = new Set(memo.attachments.map((attachment) => attachment.name));
    const kept = (stored.files ?? []).filter((file) => listed.has(attachmentNameOf(file.id)));
    const dropped = (stored.files ?? []).filter((file) => !listed.has(attachmentNameOf(file.id)));
    const nextFiles = [...kept, ...added];
    const next: OutboxRecord = {
      ...stored,
      editedPaths:
        stored.createStarted || !stored.editedPaths ? [...new Set([...(stored.editedPaths ?? []), ...paths])] : stored.editedPaths,
      request: toBinary(CreateMemoRequestSchema, create(CreateMemoRequestSchema, { ...request, memo })),
      state: "queued",
      attempts: 0,
      lastError: undefined,
      files: nextFiles.length > 0 ? nextFiles : undefined,
    };
    return { next, dropped };
  };

  let result: ReturnType<typeof edit> | undefined;
  try {
    // The edit is applied to the record as the database holds it, which another tab may have
    // changed since this tab last read it: only the fields named in `paths` are this edit's.
    // The new record and the removal of the bytes it no longer lists commit together. Until
    // then the stored memo is the old one, and its files are all still there to send.
    result = await withTransaction<ReturnType<typeof edit>>([OUTBOX_STORE, OUTBOX_FILES_STORE], "readwrite", (transaction, done) => {
      const store = transaction.objectStore(OUTBOX_STORE);
      const read = store.get(id);
      read.onsuccess = () => {
        // Sent or discarded elsewhere meanwhile: there is nothing to edit, and it is not made again.
        if (read.result === undefined || (read.result as OutboxRecord).discardedAt) return;
        const edited = edit(read.result as OutboxRecord);
        store.put(edited.next);
        for (const file of edited.dropped) transaction.objectStore(OUTBOX_FILES_STORE).delete(file.id);
        done(edited);
      };
    });
  } catch (error) {
    forgetFiles({ ...cached, files: added });
    throw error;
  }
  if (!result) {
    forgetFiles({ ...cached, files: added });
    return undefined;
  }
  forgetFiles({ ...cached, files: result.dropped });
  adoptRecord(result.next);
  return buildPendingMemo(result.next);
}

/**
 * Stops showing a record's files from local bytes, because the server has them now. Called
 * before the created memo is taken into the caches, so every view that draws it from then
 * on asks the server for its files.
 */
export function releaseOutboxFiles(id: string) {
  const record = getOutboxRecord(id);
  if (record) forgetFiles(record);
}

/** The record with this ID as it is now. Its files' states change while it is being sent. */
export const getOutboxRecord = (id: string): OutboxRecord | undefined => records.find((record) => record.id === id);

/** Marks the first create before sending, so later edits can record their field masks. */
export async function beginOutboxCreate(record: OutboxRecord) {
  if (record.createStarted) return true;
  return Boolean(
    await patchRecord(record.id, (stored) =>
      stored.state === "queued" && sameRequest(stored.request, record.request) ? { ...stored, createStarted: true } : undefined,
    ),
  );
}

export async function markDiscardChecked(id: string) {
  await patchRecord(id, (stored) => (stored.discardedAt ? { ...stored, discardCheckedAt: Date.now() } : undefined));
}

/** Records how far one of a record's files has got. Nothing is written when the memo no longer has the file. */
export async function markOutboxFile(recordId: string, fileId: string, state: OutboxFileState) {
  await patchRecord(recordId, (stored) =>
    stored.files?.some((file) => file.id === fileId)
      ? { ...stored, files: stored.files.map((file) => (file.id === fileId ? { ...file, state } : file)) }
      : undefined,
  );
}

/** Whether a stored record is still the revision a request was made from. Without `sent`, any revision is. */
const isRevision = (stored: OutboxRecord, sent?: Uint8Array) => !sent || sameRequest(stored.request, sent);

/**
 * The server will not accept this memo. It stays, with the reason, until the user acts.
 * `sent` is the request that was refused: a memo edited since is another memo, and stays queued.
 */
export async function rejectOutboxRecord(id: string, error: OutboxError, sent?: Uint8Array) {
  await patchRecord(id, (stored) => (isRevision(stored, sent) ? { ...stored, state: "rejected", lastError: error } : undefined));
}

/**
 * Counts an attempt that ended in an unclear failure, and returns the new count. An attempt
 * made with a request the memo has moved on from, given as `sent`, is not counted.
 */
export async function countOutboxAttempt(id: string, error: OutboxError, sent?: Uint8Array): Promise<number> {
  const next = await patchRecord(id, (stored) =>
    isRevision(stored, sent) ? { ...stored, attempts: stored.attempts + 1, lastError: error } : undefined,
  );
  return next?.attempts ?? 0;
}

/** Puts a rejected record back in the queue, at its original place. */
export async function retryOutboxRecord(id: string) {
  await patchRecord(id, (stored) => ({ ...stored, state: "queued", attempts: 0, lastError: undefined }));
}

/**
 * Gives a record a new ID. Used when the server already holds another memo under the old
 * one, which only a collision can cause.
 */
export async function renewOutboxRecordId(id: string): Promise<void> {
  const nextId = newResourceId();
  const parent = memoNameOf(nextId);
  // The memo and the comments queued on it are read inside the transaction: another tab may
  // have edited or discarded any of them since this tab last read the outbox. Only the
  // record moves to the new ID; its files keep theirs, and their bytes stay. The move and
  // the comments' new parent commit together, so a failure leaves the memo queued under its
  // old ID, never under neither. A memo that is gone is not made again.
  const moved = await withTransaction<{ renewed: OutboxRecord; children: OutboxRecord[] }>(
    OUTBOX_STORE,
    "readwrite",
    (transaction, done) => {
      const store = transaction.objectStore(OUTBOX_STORE);
      const read = store.getAll();
      read.onsuccess = () => {
        const all = read.result as OutboxRecord[];
        const stored = all.find((candidate) => candidate.id === id);
        if (!stored || stored.discardedAt) return;
        const request = decodeOutboxRequest(stored);
        const renewed: OutboxRecord = {
          ...stored,
          id: nextId,
          createStarted: false,
          editedPaths: [],
          request: toBinary(CreateMemoRequestSchema, create(CreateMemoRequestSchema, { ...request, memoId: nextId })),
        };
        const children = all
          .filter((candidate) => candidate.parent === memoNameOf(id))
          .map((child): OutboxRecord => {
            const childRequest = decodeOutboxRequest(child);
            const memo = { ...(childRequest.memo ?? create(MemoSchema)), parent };
            return {
              ...child,
              parent,
              request: toBinary(CreateMemoRequestSchema, create(CreateMemoRequestSchema, { ...childRequest, memo })),
            };
          });
        store.delete(id);
        store.put(renewed);
        for (const child of children) store.put(child);
        done({ renewed, children });
      };
    },
  );
  if (!moved) {
    // Sent or discarded in another tab meanwhile: it leaves this tab's memory too.
    await syncOutboxRecord(id);
    return;
  }
  const replaced = new Set([id, ...moved.children.map((child) => child.id)]);
  records = [...records.filter((existing) => !replaced.has(existing.id)), moved.renewed, ...moved.children].sort(
    (a, b) => a.order - b.order,
  );
  memoCache.delete(id);
  rebuildSnapshot();
  getChannel()?.postMessage("changed");
}

/**
 * Discards an unsent memo for good, with the comments queued on it: they could never be
 * sent, because the memo they comment on will not exist.
 */
export async function discardOutboxRecord(id: string) {
  for (const child of records.filter((existing) => existing.parent === memoNameOf(id))) {
    await discardOutboxRecord(child.id);
  }
  await removeOutboxRecord(id, undefined, true);
}

/** Discards every unsent memo of one user. Used when that user signs out. */
export async function discardOutboxForUser(user: string) {
  for (const record of records.filter((existing) => existing.user === user)) {
    await removeOutboxRecord(record.id);
  }
}

/** How long another user's unsent memos are kept on a shared browser before they are deleted. */
export const OTHER_USER_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Deletes unsent memos that belong to other users and have waited past the retention time.
 * They stay hidden until then, so a user whose session merely expired finds them again.
 */
async function purgeOtherUsers() {
  const cutoff = Date.now() - OTHER_USER_RETENTION_MS;
  for (const record of records.filter((existing) => existing.user !== currentUser && existing.createdAt < cutoff)) {
    await removeOutboxRecord(record.id);
  }
}

/**
 * Removes a record, with its bytes. `sent` is the request the server confirmed: a record
 * edited since then is another revision, which stays queued and is sent as an update.
 * An explicit discard keeps a marker if a create might already have reached the server.
 * Resolves with whether the record was removed.
 */
export async function removeOutboxRecord(id: string, sent?: Uint8Array, discard = false): Promise<boolean> {
  const record = getOutboxRecord(id);
  // The record and its bytes go in one transaction, so a failure leaves the memo stored and
  // queued here as well, and never half removed.
  const kept = await withTransaction<OutboxRecord>([OUTBOX_STORE, OUTBOX_FILES_STORE], "readwrite", (transaction, done) => {
    const store = transaction.objectStore(OUTBOX_STORE);
    const read = store.get(id);
    read.onsuccess = () => {
      const stored = read.result as OutboxRecord | undefined;
      if (stored && sent && (stored.discardedAt || !isRevision(stored, sent))) {
        done(stored);
        return;
      }
      if (discard && stored && (stored.createStarted || !stored.editedPaths)) {
        // Keep only the ID and author needed to undo a create whose reply was lost.
        const marker: OutboxRecord = {
          ...stored,
          state: "discarded",
          discardedAt: Date.now(),
          request: new Uint8Array(),
          editedPaths: undefined,
          files: undefined,
          lastError: undefined,
        };
        store.put(marker);
        done(marker);
      } else {
        store.delete(id);
      }
      const fileIds = new Set([...(stored?.files ?? []), ...(record?.files ?? [])].map((file) => file.id));
      for (const fileId of fileIds) transaction.objectStore(OUTBOX_FILES_STORE).delete(fileId);
    };
  });
  if (kept) {
    // This tab may not have heard of the edit yet, when another tab made it.
    if (record && kept.discardedAt) forgetFiles(record);
    adoptRecord(kept);
    return false;
  }
  if (record) forgetFiles(record);
  records = records.filter((existing) => existing.id !== id);
  memoCache.delete(id);
  rebuildSnapshot();
  getChannel()?.postMessage("changed");
  return true;
}

/**
 * One record as the database holds it now, taken into memory: gone when another tab has
 * sent or discarded it, newer when another tab has edited it. For the moment just before a
 * request is made from it.
 */
export async function syncOutboxRecord(id: string): Promise<OutboxRecord | undefined> {
  const stored = await withStore<OutboxRecord | undefined>(OUTBOX_STORE, "readonly", (store) => store.get(id));
  const cached = getOutboxRecord(id);
  if (!stored) {
    if (cached) {
      forgetFiles(cached);
      records = records.filter((existing) => existing.id !== id);
      memoCache.delete(id);
      rebuildSnapshot();
    }
    return undefined;
  }
  if (!cached || !sameRequest(cached.request, stored.request) || cached.state !== stored.state) {
    const index = records.findIndex((existing) => existing.id === id);
    records = index < 0 ? [...records, stored] : records.map((existing) => (existing.id === id ? stored : existing));
    records.sort((a, b) => a.order - b.order);
    rebuildSnapshot();
  }
  return stored;
}

/**
 * Reads the outbox from the database again. For a tab that is about to send: its memory
 * may be a moment behind a record another tab has just sent or edited. Resolves with
 * whether the database could be read.
 */
export const refreshOutbox = (): Promise<boolean> => reloadOutbox(true).then(() => available);

/** Test seam: forgets everything held in memory, as a fresh page load would. */
export function resetOutboxForTests() {
  records = [];
  currentUser = undefined;
  available = false;
  persistenceRequested = false;
  loading = undefined;
  lastOrder = 0;
  snapshot = [];
  memoCache.clear();
  shownFiles.clear();
  releaseAllPendingFiles();
  listeners.clear();
  elsewhereListeners.clear();
  channel?.close();
  channel = undefined;
}
