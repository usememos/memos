/**
 * The browser database behind offline mode. One database, opened once and shared.
 * Stores are added here as the feature grows; bump DB_VERSION with each new one.
 */
const DB_NAME = "memos-offline";
const DB_VERSION = 4;

/** Unsent memos and comments, keyed by memo ID. */
export const OUTBOX_STORE = "outbox";
/** Editor drafts, keyed by account and editing session. */
export const DRAFTS_STORE = "drafts";
/** Draft save order shared across tabs, keyed by draft key. */
export const DRAFT_REVISIONS_STORE = "draft-revisions";
/** The bytes of draft and unsent files, keyed by attachment ID. */
export const OUTBOX_FILES_STORE = "outbox-files";
/** The reading copy: the data of views the user opened, keyed by query hash. */
export const VIEWS_STORE = "views";
/** The reading copy: the account and instance the app last started with, keyed by kind. */
export const SNAPSHOT_STORE = "snapshots";

let opening: Promise<IDBDatabase> | undefined;

function openOfflineDatabase(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available"));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    let blocked = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) db.createObjectStore(OUTBOX_STORE, { keyPath: "id" });
      if (!db.objectStoreNames.contains(OUTBOX_FILES_STORE)) db.createObjectStore(OUTBOX_FILES_STORE, { keyPath: "id" });
      if (!db.objectStoreNames.contains(DRAFTS_STORE)) {
        db.createObjectStore(DRAFTS_STORE, { keyPath: "key" }).createIndex("fileIds", "fileIds", { multiEntry: true });
      }
      if (!db.objectStoreNames.contains(DRAFT_REVISIONS_STORE)) db.createObjectStore(DRAFT_REVISIONS_STORE);
      if (!db.objectStoreNames.contains(VIEWS_STORE)) db.createObjectStore(VIEWS_STORE, { keyPath: "hash" });
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) db.createObjectStore(SNAPSHOT_STORE, { keyPath: "kind" });
    };
    request.onsuccess = () => {
      const db = request.result;
      // Being blocked does not cancel the request: it can still succeed once the other tab
      // lets go. Nobody is waiting for that connection any more, so it is closed.
      if (blocked) {
        db.close();
        return;
      }
      // Another tab wants to upgrade: let it, and open again on the next use.
      db.onversionchange = () => {
        db.close();
        opening = undefined;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("Could not open the offline database"));
    request.onblocked = () => {
      blocked = true;
      reject(new Error("The offline database is blocked by another tab"));
    };
  });
  opening.catch(() => {
    opening = undefined;
  });
  return opening;
}

/** Test seam: forgets the open connection, as a fresh page load would. */
export function closeOfflineDatabaseForTests() {
  void opening?.then((db) => db.close()).catch(() => undefined);
  opening = undefined;
}

// What waits in drafts or the outbox exists nowhere else, so a write to it is flushed to disk before
// it counts as saved. The reading copy can always be fetched again and keeps the default.
const STRICT_STORES = new Set([OUTBOX_STORE, OUTBOX_FILES_STORE, DRAFTS_STORE, DRAFT_REVISIONS_STORE]);

/**
 * Runs `run` in one transaction over the named stores and resolves only once the transaction
 * has completed, which is when a write is durable. Everything `run` does commits together or
 * not at all. `done` sets the value the promise resolves with.
 */
export async function withTransaction<T>(
  storeNames: string | string[],
  mode: IDBTransactionMode,
  run: (transaction: IDBTransaction, done: (value: T) => void) => void,
): Promise<T | undefined> {
  const db = await openOfflineDatabase();
  const strict = mode === "readwrite" && [storeNames].flat().some((name) => STRICT_STORES.has(name));
  return new Promise<T | undefined>((resolve, reject) => {
    const transaction = db.transaction(storeNames, mode, strict ? { durability: "strict" } : undefined);
    let result: T | undefined;
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error ?? new Error("The offline database write failed"));
    transaction.onabort = () => reject(transaction.error ?? new Error("The offline database write was aborted"));
    run(transaction, (value) => {
      result = value;
    });
  });
}

/**
 * Runs one request in its own transaction and resolves only once the transaction has
 * completed, which is when a write is durable. A caller may then tell the user it is saved.
 */
export function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T> | undefined,
): Promise<T | undefined> {
  return withTransaction<T>(storeName, mode, (transaction, done) => {
    const request = run(transaction.objectStore(storeName));
    if (request) request.onsuccess = () => done(request.result);
  });
}

/**
 * Changes one stored value in a single transaction, starting from what the database holds
 * now. `patch` returns the new value, or undefined to leave it as it is. Resolves with what
 * was written, or undefined when nothing was: the value is gone, or `patch` declined.
 */
export function patchInStore<T>(storeName: string, key: IDBValidKey, patch: (stored: T) => T | undefined): Promise<T | undefined> {
  return withTransaction<T>(storeName, "readwrite", (transaction, done) => {
    const store = transaction.objectStore(storeName);
    const read = store.get(key);
    read.onsuccess = () => {
      if (read.result === undefined) return;
      const next = patch(read.result as T);
      if (next === undefined) return;
      store.put(next);
      done(next);
    };
  });
}
