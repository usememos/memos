/**
 * The browser database behind offline mode. One database, opened once and shared.
 * Stores are added here as the feature grows; bump DB_VERSION with each new one.
 */
const DB_NAME = "memos-offline";
const DB_VERSION = 2;

/** Unsent memos and comments, keyed by memo ID. */
export const OUTBOX_STORE = "outbox";
/** The bytes of files that belong to an unsent memo, keyed by attachment ID. */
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
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) db.createObjectStore(OUTBOX_STORE, { keyPath: "id" });
      if (!db.objectStoreNames.contains(OUTBOX_FILES_STORE)) db.createObjectStore(OUTBOX_FILES_STORE, { keyPath: "id" });
      if (!db.objectStoreNames.contains(VIEWS_STORE)) db.createObjectStore(VIEWS_STORE, { keyPath: "hash" });
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) db.createObjectStore(SNAPSHOT_STORE, { keyPath: "kind" });
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab wants to upgrade: let it, and open again on the next use.
      db.onversionchange = () => {
        db.close();
        opening = undefined;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("Could not open the offline database"));
    request.onblocked = () => reject(new Error("The offline database is blocked by another tab"));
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

/**
 * Runs one request in its own transaction and resolves only once the transaction has
 * completed, which is when a write is durable. A caller may then tell the user it is saved.
 */
export async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T> | undefined,
): Promise<T | undefined> {
  const db = await openOfflineDatabase();
  return new Promise<T | undefined>((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    let result: T | undefined;
    const request = run(transaction.objectStore(storeName));
    if (request) {
      request.onsuccess = () => {
        result = request.result;
      };
    }
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error ?? new Error("The offline database write failed"));
    transaction.onabort = () => reject(transaction.error ?? new Error("The offline database write was aborted"));
  });
}
