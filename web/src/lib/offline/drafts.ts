import { DRAFT_REVISIONS_STORE, DRAFTS_STORE, OUTBOX_FILES_STORE, OUTBOX_STORE, withStore, withTransaction } from "./db";
import { newResourceId } from "./ids";
import type { OutboxRecord } from "./outbox";

/** Drafts and queued memos point to the same immutable bytes, even across a reload. */
export interface StoredFileBytes {
  id: string;
  data: ArrayBuffer;
  type: string;
  storedAt: number;
}

interface StoredDraft {
  key: string;
  raw: string;
  fileIds: string[];
}

/** `next` orders reservations across tabs; `applied` is the last revision written. */
interface DraftRevision {
  next: number;
  applied: number;
  /** The smallest localStorage claim that can still supersede this record. */
  localFloor: number;
}

export const DRAFT_REVISION_KEY_PREFIX = "memos-draft-revision:";
const SIGN_OUT_CUTOFF_PREFIX = "__draft-signout__:";
const localRevisions = new Map<string, number>();

export type DraftRevisionClaim = number | Promise<number>;

function revisionStorageKey(key: string): string {
  return `${DRAFT_REVISION_KEY_PREFIX}${key}`;
}

function signOutCutoffKey(user: string): string {
  return `${SIGN_OUT_CUTOFF_PREFIX}${user}`;
}

function draftOwner(key: string): string | undefined {
  return /^(.+)-(?:new|edit|comment):/.exec(key)?.[1];
}

function requestClock(): number {
  if (typeof performance !== "undefined" && performance.timeOrigin) {
    return Math.floor((performance.timeOrigin + performance.now()) * 1000);
  }
  return Date.now() * 1000;
}

const fileIds = new WeakMap<Blob, string>();

export function draftFileId(file: Blob, attachmentId?: string): string {
  const id = attachmentId ?? fileIds.get(file) ?? newResourceId();
  fileIds.set(file, id);
  return id;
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

/** Never re-read a video on each keystroke or when handing it to the outbox. */
export async function prepareFile(id: string, blob: Blob): Promise<StoredFileBytes | undefined> {
  if (fileIds.get(blob) === id && (await withStore(OUTBOX_FILES_STORE, "readonly", (store) => store.getKey(id)))) return;
  return { id, type: blob.type, data: await readBytes(blob), storedAt: Date.now() };
}

/** Another tab could have discarded a draft since prepareFile checked its bytes.
 * Abort the save in that case so the live editor keeps the file for a retry. */
export function requireFiles(transaction: IDBTransaction, ids: Iterable<string>) {
  const files = transaction.objectStore(OUTBOX_FILES_STORE);
  for (const id of ids) {
    const request = files.getKey(id);
    request.onsuccess = () => {
      if (request.result === undefined) transaction.abort();
    };
  }
}

export const LOCAL_WRITE_STORES = [DRAFTS_STORE, OUTBOX_FILES_STORE, OUTBOX_STORE];

/** Check both owners in the deleting transaction. A different tab may have just queued the draft. */
export function removeUnusedFiles(transaction: IDBTransaction, ids: string[], olderThan?: number) {
  if (!ids.length) return;
  const queued = transaction.objectStore(OUTBOX_STORE).getAll();
  queued.onsuccess = () => {
    const kept = new Set((queued.result as OutboxRecord[]).flatMap((record) => record.files?.map((file) => file.id) ?? []));
    const drafts = transaction.objectStore(DRAFTS_STORE).index("fileIds");
    const files = transaction.objectStore(OUTBOX_FILES_STORE);
    for (const id of ids) {
      if (kept.has(id)) continue;
      const owner = drafts.getKey(id);
      owner.onsuccess = () => {
        if (owner.result !== undefined) return;
        if (olderThan === undefined) {
          files.delete(id);
          return;
        }
        const file = files.get(id);
        file.onsuccess = () => {
          if (file.result?.storedAt < olderThan) files.delete(id);
        };
      };
    }
  };
}

function reserveLocalRevision(key: string) {
  const storageKey = revisionStorageKey(key);
  let shared = 0;
  try {
    shared = Number(localStorage.getItem(storageKey)) || 0;
  } catch {
    // Storage may be unavailable even when IndexedDB works.
  }
  const floor = Math.max(shared + 1, requestClock());
  const revision = Math.max(floor, (localRevisions.get(key) ?? 0) + 1);
  localRevisions.set(key, revision);
  let stored = true;
  try {
    localStorage.setItem(storageKey, String(revision));
  } catch {
    stored = false;
  }
  return { revision, stored, floor };
}

/** Synchronous request ordering for callers that can persist tokens through localStorage. */
export function reserveDraftRevision(key: string): number {
  return reserveLocalRevision(key).revision;
}

async function reserveRevisionInDatabase(key: string, floor: number): Promise<number> {
  const revision = await withTransaction<number>(DRAFT_REVISIONS_STORE, "readwrite", (transaction, done) => {
    const revisions = transaction.objectStore(DRAFT_REVISIONS_STORE);
    const current = revisions.get(key);
    current.onsuccess = () => {
      const record = current.result as DraftRevision | undefined;
      // A tab opening the database for the first time can arrive after a newer
      // request. Break ties in database order without advancing the local clock.
      if (record && floor < record.localFloor) {
        done(0);
        return;
      }
      const next = Math.max((record?.next ?? 0) + 1, floor);
      revisions.put({ next, applied: record?.applied ?? 0, localFloor: floor } satisfies DraftRevision, key);
      done(next);
    };
  });
  if (revision === undefined) throw new Error("Could not reserve a draft revision");
  return revision;
}

/** Claims order when requested; falls back to the shared IndexedDB sequence if localStorage rejects writes. */
export function claimDraftRevision(key: string): DraftRevisionClaim {
  const { revision, stored, floor } = reserveLocalRevision(key);
  if (stored) return revision;
  const pending = reserveRevisionInDatabase(key, floor);
  void pending.catch(() => undefined);
  return pending;
}

export function latestDraftRevision(key: string): number | undefined {
  const local = localRevisions.get(key);
  try {
    const stored = Number(localStorage.getItem(revisionStorageKey(key)));
    if (Number.isFinite(stored) && stored > 0) return local === undefined ? stored : Math.max(local, stored);
  } catch {
    // Fall back to the in-memory value.
  }
  return local;
}

export function draftRevisionKeys(user: string): string[] {
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const storageKey = localStorage.key(i);
      if (!storageKey?.startsWith(DRAFT_REVISION_KEY_PREFIX)) continue;
      const key = storageKey.slice(DRAFT_REVISION_KEY_PREFIX.length);
      if (isDraftKeyForUser(key, user)) keys.push(key);
    }
  } catch {
    // Storage may be unavailable.
  }
  return keys;
}

export async function writeDraft(
  key: string,
  raw: string | undefined,
  files = new Map<string, File>(),
  reservedRevision?: DraftRevisionClaim,
): Promise<boolean> {
  const claim = reservedRevision ?? claimDraftRevision(key);
  const revision = await claim;
  if (!revision) return false;
  const added: StoredFileBytes[] = [];
  for (const [id, file] of files) {
    const bytes = await prepareFile(id, file);
    if (bytes) added.push(bytes);
  }
  let applied = false;
  await withTransaction([...LOCAL_WRITE_STORES, DRAFT_REVISIONS_STORE], "readwrite", (transaction) => {
    const revisions = transaction.objectStore(DRAFT_REVISIONS_STORE);
    const owner = draftOwner(key);
    const cutoffKey = owner ? signOutCutoffKey(owner) : undefined;
    let currentRecord: DraftRevision | undefined;
    let cutoffRecord: DraftRevision | undefined;
    let remaining = cutoffKey ? 2 : 1;
    const commit = () => {
      if (--remaining > 0) return;
      if (cutoffRecord && revision <= cutoffRecord.applied) return;
      let localFloor = currentRecord?.localFloor ?? 0;
      let assigned = revision;
      if (typeof claim === "number") {
        // Compare local claims in their own order before advancing the database
        // sequence. A restored tab may know nothing about fallback reservations.
        if (claim < localFloor) return;
        localFloor = claim + 1;
        assigned = Math.max(claim, (currentRecord?.next ?? 0) + 1);
      }
      if (currentRecord && assigned <= currentRecord.applied) return;
      applied = true;
      revisions.put({ next: Math.max(currentRecord?.next ?? 0, assigned), applied: assigned, localFloor } satisfies DraftRevision, key);
      const drafts = transaction.objectStore(DRAFTS_STORE);
      const previous = drafts.get(key);
      previous.onsuccess = () => {
        const old = previous.result as StoredDraft | undefined;
        for (const bytes of added) transaction.objectStore(OUTBOX_FILES_STORE).put(bytes);
        requireFiles(transaction, files.keys());
        if (raw !== undefined) drafts.put({ key, raw, fileIds: [...files.keys()] } satisfies StoredDraft);
        else drafts.delete(key);
        if (old)
          removeUnusedFiles(
            transaction,
            old.fileIds.filter((id) => !files.has(id)),
          );
      };
    };
    const current = revisions.get(key);
    current.onsuccess = () => {
      currentRecord = current.result as DraftRevision | undefined;
      commit();
    };
    if (cutoffKey) {
      const cutoff = revisions.get(cutoffKey);
      cutoff.onsuccess = () => {
        cutoffRecord = cutoff.result as DraftRevision | undefined;
        commit();
      };
    }
  });
  return applied;
}

export async function readDraft(key: string) {
  const files = new Map<string, StoredFileBytes>();
  const raw = await withTransaction<string>([DRAFTS_STORE, OUTBOX_FILES_STORE], "readonly", (transaction, done) => {
    const request = transaction.objectStore(DRAFTS_STORE).get(key);
    request.onsuccess = () => {
      const draft = request.result as StoredDraft | undefined;
      if (!draft) return;
      done(draft.raw);
      for (const id of draft.fileIds) {
        const read = transaction.objectStore(OUTBOX_FILES_STORE).get(id);
        read.onsuccess = () => {
          if (read.result) files.set(id, read.result);
        };
      }
    };
  });
  return { raw, files };
}

/** Usernames may contain hyphens. "users/alice-work" must survive "users/alice" signing out. */
export function isDraftKeyForUser(key: string, user: string) {
  return key.startsWith(`${user}-`) && /^(new|edit|comment):/.test(key.slice(user.length + 1));
}

export async function draftKeys(user: string) {
  const keys = await withStore(DRAFTS_STORE, "readonly", (store) => store.getAllKeys());
  return (keys ?? []).filter((key): key is string => typeof key === "string" && isDraftKeyForUser(key, user));
}

export function invalidateDraftRevisions(user: string): Map<string, number> {
  const cutoffs = new Map<string, number>();
  for (const key of draftRevisionKeys(user)) cutoffs.set(key, reserveDraftRevision(key));
  const cutoffKey = signOutCutoffKey(user);
  cutoffs.set(cutoffKey, reserveDraftRevision(cutoffKey));
  return cutoffs;
}

export async function clearDrafts(user: string, cutoffs = invalidateDraftRevisions(user)) {
  for (const key of await draftKeys(user).catch(() => [])) {
    if (!cutoffs.has(key)) cutoffs.set(key, reserveDraftRevision(key));
  }
  // Commit the cutoff first. Even if file cleanup aborts, an older save in
  // another tab must never be able to put the signed-out user's draft back.
  await withTransaction(DRAFT_REVISIONS_STORE, "readwrite", (transaction) => {
    const revisions = transaction.objectStore(DRAFT_REVISIONS_STORE);
    const allKeys = revisions.getAllKeys();
    allKeys.onsuccess = () => {
      const keys = new Set(cutoffs.keys());
      for (const key of allKeys.result) {
        if (typeof key === "string" && isDraftKeyForUser(key, user)) keys.add(key);
      }
      for (const key of keys) {
        const current = revisions.get(key);
        current.onsuccess = () => {
          const record = current.result as DraftRevision | undefined;
          const cutoff = cutoffs.get(key) ?? 0;
          const localFloor = Math.max(record?.localFloor ?? 0, cutoff + 1);
          const next = Math.max(record?.next ?? 0, cutoff);
          revisions.put({ next, applied: next, localFloor } satisfies DraftRevision, key);
        };
      }
    };
  });
  await withTransaction(LOCAL_WRITE_STORES, "readwrite", (transaction) => {
    const drafts = transaction.objectStore(DRAFTS_STORE);
    const request = drafts.getAll(IDBKeyRange.bound(`${user}-`, `${user}-\uffff`));
    request.onsuccess = () => {
      const owned = (request.result as StoredDraft[]).filter((draft) => isDraftKeyForUser(draft.key, user));
      for (const draft of owned) drafts.delete(draft.key);
      removeUnusedFiles(
        transaction,
        owned.flatMap((draft) => draft.fileIds),
      );
    };
  });
}
