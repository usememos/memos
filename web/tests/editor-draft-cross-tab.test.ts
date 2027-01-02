import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/toast", () => ({ showErrorToast: vi.fn() }));

type CacheService = typeof import("@/components/MemoEditor/edit/services/cacheService")["cacheService"];

const key = "users/alice-new:home";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function loadTab(): Promise<CacheService> {
  vi.resetModules();
  const { cacheService } = await import("@/components/MemoEditor/edit/services/cacheService");
  return cacheService;
}

async function readStoredDraft(draftKey: string) {
  vi.resetModules();
  const { readDraft } = await import("@/lib/offline/drafts");
  return readDraft(draftKey);
}

async function seedLegacyDraft(draftKey: string, raw: string) {
  vi.resetModules();
  const { DRAFTS_STORE, withStore } = await import("@/lib/offline/db");
  await withStore(DRAFTS_STORE, "readwrite", (store) => store.put({ key: draftKey, raw, fileIds: [] }));
}

async function slowFile(name: string, content: string) {
  const started = deferred();
  const release = deferred();
  const file = new File([content], name, { type: "text/plain" });
  Object.defineProperty(file, "arrayBuffer", {
    configurable: true,
    value: async () => {
      started.resolve();
      await release.promise;
      return new TextEncoder().encode(content).buffer;
    },
  });
  return { file, local: { file, previewUrl: `blob:${name}` }, started: started.promise, release: release.resolve };
}

describe("cross-tab draft saves", () => {
  let tabs: CacheService[] = [];

  beforeEach(() => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    localStorage.clear();
    tabs = [];
  });

  afterEach(() => {
    for (const tab of tabs) tab.clearAll();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("keeps the newer draft when an older tab finishes reading its attachment later", async () => {
    const tabA = await loadTab();
    const tabB = await loadTab();
    tabs.push(tabA, tabB);
    const slow = await slowFile("old.txt", "from tab A");

    tabA.saveNow(key, { content: "older draft", attachments: [], localFiles: [slow.local] });
    await slow.started;
    tabB.saveNow(key, { content: "latest writing in tab B", attachments: [] });

    expect((await tabB.restore(key, (file) => `blob:${file.name}`))?.content).toBe("latest writing in tab B");
    expect(localStorage.getItem(key)).toBeNull();

    slow.release();
    const restored = await tabA.restore(key, (file) => `blob:${file.name}`);
    expect(restored?.content).toBe("latest writing in tab B");
    expect(restored?.localFiles).toEqual([]);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("keeps the files of the newer save when an older tab finishes later", async () => {
    const tabA = await loadTab();
    const tabB = await loadTab();
    tabs.push(tabA, tabB);
    const slow = await slowFile("a.txt", "from tab A");
    const fileB = new File(["from tab B"], "b.txt", { type: "text/plain" });
    const localB = { file: fileB, previewUrl: "blob:b.txt" };

    tabA.saveNow(key, { content: "older draft", attachments: [], localFiles: [slow.local] });
    await slow.started;
    tabB.saveNow(key, { content: "tab B with its own file", attachments: [], localFiles: [localB] });

    const restoredB = await tabB.restore(key, (file) => `blob:${file.name}`);
    expect(restoredB?.content).toBe("tab B with its own file");
    expect(restoredB?.localFiles?.map((entry) => entry.file.name)).toEqual(["b.txt"]);

    slow.release();
    const restoredA = await tabA.restore(key, (file) => `blob:${file.name}`);
    expect(restoredA?.content).toBe("tab B with its own file");
    expect(restoredA?.localFiles?.map((entry) => entry.file.name)).toEqual(["b.txt"]);

    const stored = await readStoredDraft(key);
    expect([...stored.files.values()].map((entry) => new TextDecoder().decode(entry.data))).toEqual(["from tab B"]);
  });

  it("does not resurrect a draft discarded by another tab while an older save is reading files", async () => {
    const tabA = await loadTab();
    const tabB = await loadTab();
    tabs.push(tabA, tabB);
    const slow = await slowFile("old.txt", "from tab A");

    tabA.saveNow(key, { content: "older draft", attachments: [], localFiles: [slow.local] });
    await slow.started;
    tabB.clear(key);

    expect(await tabB.restore(key, (file) => `blob:${file.name}`)).toBeUndefined();

    slow.release();
    expect(await tabA.restore(key, (file) => `blob:${file.name}`)).toBeUndefined();
    expect((await readStoredDraft(key)).files.size).toBe(0);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("keeps the newer tab's draft when this tab queued an older save behind a slow one", async () => {
    const tabA = await loadTab();
    const tabB = await loadTab();
    tabs.push(tabA, tabB);
    const slow = await slowFile("first.txt", "from first save");

    tabA.saveNow(key, { content: "first save in tab A", attachments: [], localFiles: [slow.local] });
    await slow.started;
    tabA.saveNow(key, { content: "queued second save in tab A", attachments: [] });
    tabB.saveNow(key, { content: "latest writing in tab B", attachments: [] });

    expect((await tabB.restore(key, (file) => `blob:${file.name}`))?.content).toBe("latest writing in tab B");

    slow.release();
    expect((await tabA.restore(key, (file) => `blob:${file.name}`))?.content).toBe("latest writing in tab B");
  });

  it("keeps the newer tab's draft when this tab queued a delete behind a slow save", async () => {
    const tabA = await loadTab();
    const tabB = await loadTab();
    tabs.push(tabA, tabB);
    const slow = await slowFile("first.txt", "from first save");

    tabA.saveNow(key, { content: "first save in tab A", attachments: [], localFiles: [slow.local] });
    await slow.started;
    tabA.clear(key);
    tabB.saveNow(key, { content: "latest writing in tab B", attachments: [] });

    expect((await tabB.restore(key, (file) => `blob:${file.name}`))?.content).toBe("latest writing in tab B");

    slow.release();
    expect((await tabA.restore(key, (file) => `blob:${file.name}`))?.content).toBe("latest writing in tab B");
  });

  it("invalidates another tab's in-flight save when signing out", async () => {
    const tabA = await loadTab();
    const tabB = await loadTab();
    tabs.push(tabA, tabB);
    const slow = await slowFile("old.txt", "from tab A");

    tabA.saveNow(key, { content: "older draft", attachments: [], localFiles: [slow.local] });
    await slow.started;
    await tabB.discardOnSignOut("users/alice");
    slow.release();

    expect(await tabA.restore(key, (file) => `blob:${file.name}`)).toBeUndefined();
    const stored = await readStoredDraft(key);
    expect(stored.raw).toBeUndefined();
    expect(stored.files.size).toBe(0);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("keeps a newer save when an older tab flushes a debounced save", async () => {
    const tabA = await loadTab();
    const tabB = await loadTab();
    tabs.push(tabA, tabB);

    tabA.save(key, { content: "debounced draft in tab A", attachments: [] });
    tabB.saveNow(key, { content: "latest writing in tab B", attachments: [] });
    expect((await tabB.restore(key, (file) => `blob:${file.name}`))?.content).toBe("latest writing in tab B");

    tabA.flush(key);
    expect((await tabA.restore(key, (file) => `blob:${file.name}`))?.content).toBe("latest writing in tab B");
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("does not let a debounced save resurrect a draft discarded by another tab", async () => {
    const tabA = await loadTab();
    const tabB = await loadTab();
    tabs.push(tabA, tabB);

    tabA.save(key, { content: "debounced draft in tab A", attachments: [] });
    tabB.clear(key);
    expect(await tabB.restore(key, (file) => `blob:${file.name}`)).toBeUndefined();

    tabA.flush(key);
    expect(await tabA.restore(key, (file) => `blob:${file.name}`)).toBeUndefined();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("does not let a debounced save resurrect a draft cleared on sign-out", async () => {
    const tabA = await loadTab();
    const tabB = await loadTab();
    tabs.push(tabA, tabB);

    tabA.save(key, { content: "debounced draft in tab A", attachments: [] });
    await tabB.discardOnSignOut("users/alice");
    tabA.flush(key);

    expect(await tabA.restore(key, (file) => `blob:${file.name}`)).toBeUndefined();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("keeps initiation order when one tab opens IndexedDB for the first time", async () => {
    const tabB = await loadTab();
    await tabB.restore(key, vi.fn());
    const tabA = await loadTab();
    tabs.push(tabA, tabB);

    tabA.saveNow(key, { content: "older draft from cold tab A", attachments: [] });
    tabB.saveNow(key, { content: "newer draft from warm tab B", attachments: [] });
    await Promise.all([tabA.restore(key, vi.fn()), tabB.restore(key, vi.fn())]);

    expect((await tabB.restore(key, vi.fn()))?.content).toBe("newer draft from warm tab B");
  });

  it("keeps request order when a fallback reservation waits for a cold database connection", async () => {
    const warm = await loadTab();
    await warm.restore(key, vi.fn());
    const cold = await loadTab();
    tabs.push(cold, warm);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    });
    vi.spyOn(performance, "now").mockReturnValueOnce(100).mockReturnValue(200);
    cold.saveNow(key, { content: "older", attachments: [] });
    warm.saveNow(key, { content: "newer", attachments: [] });
    await Promise.all([cold.restore(key, vi.fn()), warm.restore(key, vi.fn())]);
    expect((await warm.restore(key, vi.fn()))?.content).toBe("newer");
  });

  it("keeps a newer checkpoint when IndexedDB is unavailable", async () => {
    const tabA = await loadTab();
    const tabB = await loadTab();
    tabs.push(tabA, tabB);
    vi.stubGlobal("indexedDB", undefined);

    tabA.save(key, { content: "debounced draft in tab A", attachments: [] });
    tabB.saveNow(key, { content: "latest checkpoint in tab B", attachments: [] });
    expect((await tabB.restore(key, vi.fn()))?.content).toBe("latest checkpoint in tab B");

    tabA.flush(key);
    expect((await tabA.restore(key, vi.fn()))?.content).toBe("latest checkpoint in tab B");
  });

  it("invalidates an in-flight save on sign-out when localStorage rejects writes", async () => {
    const tabA = await loadTab();
    const tabB = await loadTab();
    tabs.push(tabA, tabB);
    const slow = await slowFile("old.txt", "from tab A");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    });

    tabA.saveNow(key, { content: "older draft", attachments: [], localFiles: [slow.local] });
    await slow.started;
    await tabB.discardOnSignOut("users/alice");
    slow.release();

    expect(await tabA.restore(key, (file) => `blob:${file.name}`)).toBeUndefined();
    const stored = await readStoredDraft(key);
    expect(stored.raw).toBeUndefined();
    expect(stored.files.size).toBe(0);
  });

  it("orders saves from separate tabs when clocks tie and localStorage rejects writes", async () => {
    const tabA = await loadTab();
    const tabB = await loadTab();
    tabs.push(tabA, tabB);
    await tabA.restore(key, vi.fn());
    await tabB.restore(key, vi.fn());
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    });
    vi.spyOn(performance, "now").mockReturnValue(100);

    tabA.saveNow(key, { content: "older draft from tab A", attachments: [] });
    tabB.saveNow(key, { content: "newer draft from tab B", attachments: [] });
    await Promise.all([tabA.restore(key, vi.fn()), tabB.restore(key, vi.fn())]);

    expect((await tabB.restore(key, vi.fn()))?.content).toBe("newer draft from tab B");
  });

  it("keeps the newer checkpoint when only the revision key rejects writes", async () => {
    const first = await loadTab();
    const second = await loadTab();
    tabs.push(first, second);
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
      if (name.startsWith("memos-draft-revision:")) throw new DOMException("quota exceeded", "QuotaExceededError");
      setItem.call(this, name, value);
    });

    first.save(key, { content: "old", attachments: [] });
    second.saveNow(key, { content: "new", attachments: [] });
    first.flush(key);
    expect(first.load(key)).toBe("new");
    await Promise.all([first.restore(key, vi.fn()), second.restore(key, vi.fn())]);
    expect((await first.restore(key, vi.fn()))?.content).toBe("new");
  });

  it.each([false, true])("saves after localStorage recovers with a tied clock (new tab: %s)", async (reload) => {
    const first = await loadTab();
    const second = reload ? await loadTab() : first;
    tabs.push(first, second);
    vi.spyOn(performance, "now").mockReturnValue(100);
    const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    });
    first.saveNow(key, { content: "first", attachments: [] });
    expect((await first.restore(key, vi.fn()))?.content).toBe("first");
    blocked.mockRestore();

    second.saveNow(key, { content: "second", attachments: [] });
    expect((await second.restore(key, vi.fn()))?.content).toBe("second");
  });

  it("invalidates in-flight saves even when deleting the signed-out user's drafts fails", async () => {
    const first = await loadTab();
    const second = await loadTab();
    tabs.push(first, second);
    const slow = await slowFile("old.txt", "old");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    });
    first.saveNow(key, { content: "old", attachments: [], localFiles: [slow.local] });
    await slow.started;
    const getAll = IDBObjectStore.prototype.getAll;
    const failure = vi.spyOn(IDBObjectStore.prototype, "getAll").mockImplementation(function (this: IDBObjectStore, ...args) {
      if (this.name === "drafts") this.transaction.abort();
      return getAll.apply(this, args);
    });
    await expect(second.discardOnSignOut("users/alice")).rejects.toThrow();
    failure.mockRestore();
    slow.release();
    expect(await first.restore(key, vi.fn())).toBeUndefined();
  });

  it("invalidates a debounced save on sign-out when IndexedDB is unavailable", async () => {
    const tabA = await loadTab();
    const tabB = await loadTab();
    tabs.push(tabA, tabB);
    vi.stubGlobal("indexedDB", undefined);

    tabA.save(key, { content: "debounced draft in tab A", attachments: [] });
    await tabB.discardOnSignOut("users/alice");
    tabA.flush(key);

    expect(await tabA.restore(key, vi.fn())).toBeUndefined();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("upgrades a v3 database without losing its existing drafts", async () => {
    const legacy = "draft from database version 3";
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("memos-offline", 3);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore("outbox", { keyPath: "id" });
        db.createObjectStore("outbox-files", { keyPath: "id" });
        db.createObjectStore("drafts", { keyPath: "key" }).createIndex("fileIds", "fileIds", { multiEntry: true });
        db.createObjectStore("views", { keyPath: "hash" });
        db.createObjectStore("snapshots", { keyPath: "kind" });
      };
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction("drafts", "readwrite");
        transaction.objectStore("drafts").put({ key, raw: legacy, fileIds: [] });
        transaction.oncomplete = () => {
          db.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      };
      request.onerror = () => reject(request.error);
    });

    const tab = await loadTab();
    tabs.push(tab);
    expect((await tab.restore(key, vi.fn()))?.content).toBe(legacy);

    tab.saveNow(key, { content: "new draft after upgrade", attachments: [] });
    expect((await tab.restore(key, vi.fn()))?.content).toBe("new draft after upgrade");
  });

  it("replaces drafts stored before revision tracking existed", async () => {
    const tab = await loadTab();
    tabs.push(tab);
    await seedLegacyDraft(key, "legacy draft");

    expect((await tab.restore(key, vi.fn()))?.content).toBe("legacy draft");

    tab.saveNow(key, { content: "new draft", attachments: [] });
    expect((await tab.restore(key, vi.fn()))?.content).toBe("new draft");
  });

  it("still restores a synchronous checkpoint when IndexedDB is unavailable", async () => {
    const tab = await loadTab();
    tabs.push(tab);
    vi.stubGlobal("indexedDB", undefined);

    tab.saveNow(key, { content: "checkpoint only", attachments: [] });
    expect((await tab.restore(key, vi.fn()))?.content).toBe("checkpoint only");
  });
});
