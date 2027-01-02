import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { draftKeyFor, legacyDraftKeyFor, migrateLegacyDraft } from "@/components/MemoEditor/edit/draftKey";
import { cacheService } from "@/components/MemoEditor/edit/services/cacheService";
import { closeOfflineDatabaseForTests } from "@/lib/offline/db";
import { clearDrafts, draftKeys, readDraft, writeDraft } from "@/lib/offline/drafts";
import { showErrorToast } from "@/lib/toast";

vi.mock("@/lib/toast", () => ({ showErrorToast: vi.fn() }));
vi.mock("@/utils/i18n", () => ({ translate: (key: string) => key }));

describe("draft keys", () => {
  it("follow what is edited", () => {
    expect(draftKeyFor({ kind: "edit", name: "memos/a" })).toBe("edit:memos/a");
    expect(draftKeyFor({ kind: "comment", parent: "memos/a" })).toBe("comment:memos/a");
    expect(draftKeyFor({ kind: "new", scope: "home" })).toBe("new:home");
    expect(draftKeyFor({ kind: "new", scope: "home", space: "spaces/work" })).toBe("new:home:spaces/work");
    expect(draftKeyFor({ kind: "new", scope: "calendar:2026-10-18" })).toBe("new:calendar:2026-10-18");
  });

  it("name the key each host chose before, where one existed", () => {
    expect(legacyDraftKeyFor({ kind: "comment", parent: "memos/a" })).toBe("memos/a-comment");
    expect(legacyDraftKeyFor({ kind: "new", scope: "home" })).toBe("home-memo-editor");
    expect(legacyDraftKeyFor({ kind: "new", scope: "global", space: "spaces/x" })).toBe("global-memo-editor:spaces/x");
    expect(legacyDraftKeyFor({ kind: "new", scope: "calendar:2026-10-18" })).toBe("calendar-day-editor:2026-10-18");
    expect(legacyDraftKeyFor({ kind: "new", scope: "map:users/1:all:35,135" })).toBe("map-editor:users/1:all:35,135");
    expect(legacyDraftKeyFor({ kind: "new", scope: "elsewhere" })).toBeUndefined();
    expect(legacyDraftKeyFor({ kind: "edit", name: "memos/a" })).toBeUndefined();
  });
});

describe("migrateLegacyDraft", () => {
  beforeEach(() => {
    vi.mocked(showErrorToast).mockClear();
    vi.stubGlobal("indexedDB", undefined);
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: vi.fn((key: string) => storage.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => storage.set(key, value)),
      removeItem: vi.fn((key: string) => storage.delete(key)),
    });
  });
  afterEach(() => {
    cacheService.clearAll();
    closeOfflineDatabaseForTests();
    vi.unstubAllGlobals();
  });

  it("does not reinsert a draft between sign-out cleanup and localStorage removal", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    // Signing out permanently stops writes for this page. Use a separate module instance.
    vi.resetModules();
    const { cacheService: cache } = await import("@/components/MemoEditor/edit/services/cacheService");
    const { migrateLegacyDraft: migrate } = await import("@/components/MemoEditor/edit/draftKey");
    const { closeOfflineDatabaseForTests: close } = await import("@/lib/offline/db");
    try {
      localStorage.setItem(cache.key("users/1", "home-memo-editor"), "Retired");
      await cache.discardOnSignOut("users/1");
      await migrate("users/1", { kind: "new", scope: "home" });

      expect(await cache.restore(cache.key("users/1", "new:home"), () => "")).toBeUndefined();
    } finally {
      close();
      vi.resetModules();
    }
  });

  it.each([undefined, "Current"])("warns on the first failed migration and retries safely with stored draft %s", async (current) => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const identity = { kind: "new", scope: "home" } as const;
    const user = current ? "users/existing" : "users/empty";
    const key = cacheService.key(user, draftKeyFor(identity));
    const oldKey = cacheService.key(user, "home-memo-editor");
    if (current) {
      await writeDraft(key, current);
      closeOfflineDatabaseForTests();
    }
    localStorage.setItem(oldKey, "Unfinished");
    vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      throw new DOMException("Unavailable", "InvalidStateError");
    });

    await migrateLegacyDraft(user, identity);
    const first = await cacheService.restore(key, () => "");
    expect(first?.content).toBe(current);
    expect(showErrorToast).toHaveBeenCalledWith("offline.draft-incomplete");
    expect(showErrorToast).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(oldKey)).toBe("Unfinished");

    await migrateLegacyDraft(user, identity);
    const draft = await cacheService.restore(key, () => "");
    expect(draft?.content).toBe(current ?? "Unfinished");
    expect(localStorage.getItem(oldKey)).toBe(current ? "Unfinished" : null);
  });

  it("keeps a newer draft and its file after the local checkpoint has been cleared", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const identity = { kind: "new", scope: "home" } as const;
    const key = cacheService.key("users/1", draftKeyFor(identity));
    const file = new File([new Uint8Array([0, 255])], "notes.bin");
    cacheService.saveNow(key, { content: "Current", attachments: [], localFiles: [{ file, previewUrl: "blob:notes" }] });
    await cacheService.restore(key, () => "blob:notes");
    expect(localStorage.getItem(key)).toBeNull();
    const legacyKey = cacheService.key("users/1", "home-memo-editor");
    localStorage.setItem(legacyKey, "Older");

    await migrateLegacyDraft("users/1", identity);

    const draft = await cacheService.restore(key, () => "blob:restored");
    expect(draft?.content).toBe("Current");
    expect(draft?.localFiles?.map((item) => item.file.name)).toEqual(["notes.bin"]);
    const { files } = await readDraft(key);
    expect([...files.values()].map(({ data }) => new Uint8Array(data))).toEqual([new Uint8Array([0, 255])]);

    // Publishing or discarding the current draft must not bring the old one back.
    cacheService.clear(key);
    await cacheService.restore(key, () => "");
    closeOfflineDatabaseForTests();
    await migrateLegacyDraft("users/1", identity);
    expect(await cacheService.restore(key, () => "")).toBeUndefined();
    expect(localStorage.getItem(legacyKey)).toBe("Older");
  });

  it("does not bring back an old draft when local storage is full during a conflict", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const identity = { kind: "new", scope: "home" } as const;
    const key = cacheService.key("users/1", draftKeyFor(identity));
    await writeDraft(key, "Current");
    localStorage.setItem(cacheService.key("users/1", "home-memo-editor"), "Older");
    vi.mocked(localStorage.setItem).mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });

    await migrateLegacyDraft("users/1", identity);
    expect((await readDraft(key)).raw).toBe("Current");
    await writeDraft(key, undefined);
    closeOfflineDatabaseForTests();
    await migrateLegacyDraft("users/1", identity);

    expect((await readDraft(key)).raw).toBeUndefined();
  });

  it.each(["save", "discard"])("keeps an old draft superseded when a pending %s has no checkpoint", async (action) => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const identity = { kind: "new", scope: "home" } as const;
    const key = cacheService.key("users/1", draftKeyFor(identity));
    localStorage.setItem(cacheService.key("users/1", "home-memo-editor"), "Older");
    vi.mocked(localStorage.setItem).mockImplementationOnce(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });

    if (action === "save") cacheService.saveNow(key, { content: "Typing", attachments: [] });
    else cacheService.clear(key);
    expect(localStorage.getItem(key)).toBeNull();
    await migrateLegacyDraft("users/1", identity);
    expect((await cacheService.restore(key, () => ""))?.content).toBe(action === "save" ? "Typing" : undefined);

    cacheService.clear(key);
    await cacheService.restore(key, () => "");
    closeOfflineDatabaseForTests();
    await migrateLegacyDraft("users/1", identity);
    expect(await cacheService.restore(key, () => "")).toBeUndefined();
  });

  it("can still import the only draft if both the checkpoint and pending write fail", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const identity = { kind: "new", scope: "home" } as const;
    const key = cacheService.key("users/retry", draftKeyFor(identity));
    localStorage.setItem(cacheService.key("users/retry", "home-memo-editor"), "Only copy");
    vi.mocked(localStorage.setItem).mockImplementationOnce(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    vi.spyOn(indexedDB, "open").mockImplementationOnce(() => {
      throw new DOMException("Unavailable", "InvalidStateError");
    });

    cacheService.saveNow(key, { content: "Typing", attachments: [] });
    await migrateLegacyDraft("users/retry", identity);
    await cacheService.restore(key, () => "");
    expect(showErrorToast).toHaveBeenCalledWith("offline.draft-incomplete");
    await migrateLegacyDraft("users/retry", identity);
    expect((await cacheService.restore(key, () => ""))?.content).toBe("Only copy");
  });

  it.each([false, true])("retries an aborted migration only if there was no conflict (current draft: %s)", async (current) => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const identity = { kind: "new", scope: "home" } as const;
    const user = "users/abort";
    const key = cacheService.key(user, draftKeyFor(identity));
    const legacy = cacheService.key(user, "home-memo-editor");
    localStorage.setItem(legacy, "Older");
    if (current) await writeDraft(key, "Current");
    const add = IDBObjectStore.prototype.add;
    const aborted = vi.spyOn(IDBObjectStore.prototype, "add").mockImplementationOnce(function (this: IDBObjectStore, value) {
      const request = add.call(this, value);
      this.transaction.abort();
      return request;
    });
    try {
      await migrateLegacyDraft(user, identity);
      expect(aborted).toHaveBeenCalledOnce();
    } finally {
      aborted.mockRestore();
    }

    expect(localStorage.getItem(legacy)).toBe("Older");
    expect((await readDraft(key)).raw).toBe(current ? "Current" : undefined);
    if (current) await writeDraft(key, undefined);
    closeOfflineDatabaseForTests();
    await migrateLegacyDraft(user, identity);
    expect((await readDraft(key)).raw).toBe(current ? undefined : "Older");
  });

  it("cleans up migration markers for the signed-out user only", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    const identity = { kind: "new", scope: "home" } as const;
    for (const user of ["users/alice", "users/alice-work"]) {
      const key = cacheService.key(user, draftKeyFor(identity));
      localStorage.setItem(cacheService.key(user, "home-memo-editor"), "Earlier");
      localStorage.setItem(key, "Current");
      await migrateLegacyDraft(user, identity);
      localStorage.removeItem(key);
      expect(await draftKeys(user)).toEqual([]);
    }

    await clearDrafts("users/alice");
    closeOfflineDatabaseForTests();
    await migrateLegacyDraft("users/alice", identity);
    await migrateLegacyDraft("users/alice-work", identity);

    expect((await readDraft("users/alice-new:home")).raw).toBe("Earlier");
    expect((await readDraft("users/alice-work-new:home")).raw).toBeUndefined();
  });

  it("respects a discard even after its empty checkpoint is removed", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const identity = { kind: "new", scope: "home" } as const;
    const key = cacheService.key("users/1", draftKeyFor(identity));
    localStorage.setItem(cacheService.key("users/1", "home-memo-editor"), "Older");
    cacheService.clear(key);
    expect(localStorage.getItem(key)).toBe("");

    await migrateLegacyDraft("users/1", identity);
    await cacheService.restore(key, () => "");
    expect(localStorage.getItem(key)).toBeNull();
    await migrateLegacyDraft("users/1", identity);
    expect(await cacheService.restore(key, () => "")).toBeUndefined();
  });

  it("keeps the only copy when local storage is full", async () => {
    const key = cacheService.key("users/1", "home-memo-editor");
    localStorage.setItem(key, "Unfinished");
    vi.mocked(localStorage.setItem).mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });

    await migrateLegacyDraft("users/1", { kind: "new", scope: "home" });

    expect(localStorage.getItem(key)).toBe("Unfinished");
    expect(showErrorToast).toHaveBeenCalledWith("offline.draft-incomplete");
  });

  it("leaves a pending save alone before its first checkpoint", () => {
    const identity = { kind: "new", scope: "home" } as const;
    const key = cacheService.key("users/1", draftKeyFor(identity));
    localStorage.setItem(cacheService.key("users/1", "home-memo-editor"), "Older");
    cacheService.save(key, { content: "Typing", attachments: [] });

    void migrateLegacyDraft("users/1", identity);

    expect(localStorage.getItem(key)).toBeNull();
    cacheService.flush(key);
    expect(cacheService.load(key)).toBe("Typing");
  });

  it("moves a draft from the old key to the new one, once", () => {
    const identity = { kind: "new", scope: "home", space: "spaces/work" } as const;
    const oldKey = cacheService.key("users/1", "home-memo-editor:spaces/work");
    const newKey = cacheService.key("users/1", draftKeyFor(identity));
    cacheService.saveNow(oldKey, { content: "Unfinished", attachments: [] });

    migrateLegacyDraft("users/1", identity);

    expect(cacheService.loadDraft(newKey).content).toBe("Unfinished");
    expect(localStorage.getItem(oldKey)).toBeNull();
  });

  it("keeps a draft already under the new key", () => {
    const identity = { kind: "comment", parent: "memos/a" } as const;
    cacheService.saveNow(cacheService.key("users/1", "memos/a-comment"), { content: "old", attachments: [] });
    cacheService.saveNow(cacheService.key("users/1", draftKeyFor(identity)), { content: "new", attachments: [] });

    migrateLegacyDraft("users/1", identity);

    expect(cacheService.loadDraft(cacheService.key("users/1", draftKeyFor(identity))).content).toBe("new");
  });
});
