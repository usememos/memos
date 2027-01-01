import { DRAFTS_STORE, OUTBOX_FILES_STORE, OUTBOX_STORE, withStore, withTransaction } from "./db";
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

export async function writeDraft(key: string, raw: string | undefined, files = new Map<string, File>()) {
  const added: StoredFileBytes[] = [];
  for (const [id, file] of files) {
    const bytes = await prepareFile(id, file);
    if (bytes) added.push(bytes);
  }
  await withTransaction(LOCAL_WRITE_STORES, "readwrite", (transaction) => {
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
  });
}

/** A conflicting legacy draft must not reappear after the newer draft is published or discarded. */
export function addLegacyDraft(key: string, raw: string, marker: string, hasCurrent: boolean) {
  let conflict = hasCurrent;
  return withTransaction<boolean>(DRAFTS_STORE, "readwrite", (transaction, done) => {
    const drafts = transaction.objectStore(DRAFTS_STORE);
    const superseded = drafts.getKey(marker);
    superseded.onsuccess = () => {
      if (superseded.result !== undefined) return;
      const current = drafts.getKey(key);
      current.onsuccess = () => {
        conflict ||= current.result !== undefined;
        drafts.add({ key: conflict ? marker : key, raw: conflict ? "" : raw, fileIds: [] } satisfies StoredDraft);
        done(!conflict);
      };
    };
  }).catch((error) => {
    // Fall back only if we know a newer draft exists. A failed import must remain retryable.
    if (!conflict) throw error;
    localStorage.setItem(marker, "1");
    return false;
  });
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

export async function clearDrafts(user: string) {
  await withTransaction(LOCAL_WRITE_STORES, "readwrite", (transaction) => {
    const drafts = transaction.objectStore(DRAFTS_STORE);
    const request = drafts.getAll(IDBKeyRange.bound(`${user}-`, `${user}-\uffff`));
    request.onsuccess = () => {
      const owned = (request.result as StoredDraft[]).filter(
        (draft) => isDraftKeyForUser(draft.key, user) || draft.key.startsWith(`${user}-superseded:`),
      );
      for (const draft of owned) drafts.delete(draft.key);
      removeUnusedFiles(
        transaction,
        owned.flatMap((draft) => draft.fileIds),
      );
    };
  });
}
