import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useMemoSave } from "@/components/MemoEditor/edit/hooks/useMemoSave";
import * as reachability from "@/lib/offline/reachability";
import { toast } from "@/lib/toast";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  markNewMemo: vi.fn(),
  memoSave: vi.fn(),
  createMemo: vi.fn(),
  newMemoName: null as string | null,
  content: "",
  localFiles: [] as Array<{ previewUrl: string }>,
  timestamps: {} as { createTime?: Date; updateTime?: Date },
  saving: false,
}));

vi.mock("@/connect", () => ({
  memoServiceClient: { createMemo: mocks.createMemo },
}));

vi.mock("@/components/MemoEditor/edit/services", () => ({
  errorService: { getErrorMessage: () => "save failed" },
  memoService: { save: mocks.memoSave },
  validationService: { canSave: () => ({ valid: true }) },
}));

vi.mock("@/components/MemoEditor/edit/state", () => ({
  useEditorContext: () => ({
    actions: {
      reset: () => ({ type: "reset" }),
      setLoading: (key: string, value: boolean) => ({ type: "set-loading", key, value }),
      setMetadata: (payload: unknown) => ({ type: "set-metadata", payload }),
      setLocalFiles: (payload: unknown) => ({ type: "set-local-files", payload }),
      setAttachmentOrder: (payload: unknown) => ({ type: "set-attachment-order", payload }),
      setTimestamps: (payload: unknown) => ({ type: "set-timestamps", payload }),
    },
    dispatch: mocks.dispatch,
    getState: () => ({
      content: mocks.content,
      metadata: { attachments: [], relations: [], location: undefined, space: undefined, visibility: undefined },
      localFiles: mocks.localFiles,
      attachmentOrder: [],
      ui: { isLoading: { saving: mocks.saving } },
      timestamps: mocks.timestamps,
    }),
  }),
}));

vi.mock("@/contexts/NewMemoContext", () => ({
  useNewMemo: () => ({ newMemoName: mocks.newMemoName, markNewMemo: mocks.markNewMemo }),
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string) => key,
}));

describe("useMemoSave", () => {
  beforeEach(() => {
    mocks.dispatch.mockReset();
    mocks.markNewMemo.mockReset();
    mocks.memoSave.mockReset();
    mocks.newMemoName = null;
    mocks.content = "";
    mocks.localFiles = [];
    mocks.timestamps = {};
    mocks.saving = false;
    mocks.dispatch.mockImplementation((action) => {
      if (action.type === "set-loading" && action.key === "saving") mocks.saving = action.value;
      if (action.type === "reset") mocks.saving = false;
    });
    mocks.markNewMemo.mockImplementation((value: string | null | ((current: string | null) => string | null)) => {
      mocks.newMemoName = typeof value === "function" ? value(mocks.newMemoName) : value;
    });
  });

  it("invalidates scoped attachment libraries after a memo save", async () => {
    // The service hands the create to the memo mutation, whose hook refreshes the caches.
    mocks.createMemo.mockResolvedValue({ name: "memos/new" });
    mocks.memoSave.mockImplementation(async (_state, _options, operations) => {
      const memo = await operations.createMemo({ name: "" });
      return { hasChanges: true, memoName: memo.name };
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const discardDraft = vi.fn();
    const { result } = renderHook(() => useMemoSave({ discardDraft }), { wrapper });

    await act(async () => result.current());

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["attachments", "list"] });
    expect(discardDraft).toHaveBeenCalledOnce();
    expect(mocks.markNewMemo).toHaveBeenCalledWith("memos/new");
  });

  it("refreshes the parent memo total after creating a comment", async () => {
    mocks.createMemo.mockResolvedValue({ name: "memos/comment", parent: "memos/parent" });
    mocks.memoSave.mockImplementation(async (_state, options, operations) => {
      const memo = await operations.createMemo({ name: "" }, options.parentMemoName);
      return { hasChanges: true, memoName: memo.name };
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useMemoSave({ parentMemoName: "memos/parent", discardDraft: vi.fn() }), { wrapper });

    await act(async () => result.current());

    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["memos", "comments", "memos/parent"] });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["memos", "detail", "memos/parent"] });
  });

  it.each([{ memoName: "memos/existing" }, { parentMemoName: "memos/parent" }])(
    "resets and confirms a successful closing save without advancing timers: %o",
    async (options) => {
      vi.useFakeTimers();
      try {
        mocks.memoSave.mockResolvedValue({ hasChanges: true, memoName: "memos/saved" });
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
        const onConfirm = vi.fn();
        const discardDraft = vi.fn();
        const { result } = renderHook(() => useMemoSave({ ...options, discardDraft, onConfirm }), { wrapper });

        await act(async () => result.current());

        expect(discardDraft).toHaveBeenCalledOnce();
        expect(mocks.dispatch).toHaveBeenCalledWith({ type: "reset" });
        expect(onConfirm).toHaveBeenCalledWith("memos/saved");
        expect(mocks.saving).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("keeps the session open after a background save and reports the saved memo", async () => {
    mocks.memoSave.mockResolvedValue({ hasChanges: true, memoName: "memos/saved" });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const onConfirm = vi.fn();
    const discardDraft = vi.fn();
    const onBackgroundSaved = vi.fn();
    const { result } = renderHook(() => useMemoSave({ discardDraft, onConfirm, background: true, onBackgroundSaved }), { wrapper });

    await act(async () => result.current());

    expect(onBackgroundSaved).toHaveBeenCalledWith("memos/saved", undefined, expect.objectContaining({ content: "" }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(discardDraft).not.toHaveBeenCalled();
    expect(mocks.markNewMemo).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalledWith({ type: "reset" });
    expect(mocks.saving).toBe(false);
  });

  it("reports the submitted draft, not text typed while the background save ran", async () => {
    mocks.content = "sent";
    mocks.memoSave.mockImplementation(async () => {
      mocks.content = "typed while saving";
      return { hasChanges: true, memoName: "memos/saved" };
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const onBackgroundSaved = vi.fn();
    const { result } = renderHook(() => useMemoSave({ discardDraft: vi.fn(), background: true, onBackgroundSaved }), { wrapper });

    await act(async () => result.current());

    expect(onBackgroundSaved).toHaveBeenCalledWith("memos/saved", undefined, expect.objectContaining({ content: "sent" }));
  });

  it("follows the server's timestamps after a background save", async () => {
    const submitted = new Date(2026, 10, 30, 10, 0, 0);
    const saved = new Date(2026, 10, 30, 10, 5, 0);
    mocks.timestamps = { createTime: submitted, updateTime: submitted };
    mocks.memoSave.mockResolvedValue({
      hasChanges: true,
      memoName: "memos/saved",
      createTime: timestampFromDate(saved),
      updateTime: timestampFromDate(saved),
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useMemoSave({ discardDraft: vi.fn(), background: true, onBackgroundSaved: vi.fn() }), { wrapper });

    await act(async () => result.current());

    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: "set-timestamps",
      payload: { createTime: saved, updateTime: saved },
    });
  });

  it("adopts files a background save queued instead of uploading", async () => {
    const localFile = { previewUrl: "blob:queued" };
    const attachment = { name: "attachments/queued" };
    mocks.localFiles = [localFile];
    mocks.memoSave.mockImplementation(async (_state, options) => {
      options.onFileQueued(localFile, attachment);
      return { hasChanges: true, memoName: "memos/new" };
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const onFilesAdopted = vi.fn();
    const { result } = renderHook(
      () => useMemoSave({ discardDraft: vi.fn(), background: true, onBackgroundSaved: vi.fn(), onFilesAdopted }),
      { wrapper },
    );

    await act(async () => result.current());

    expect(mocks.dispatch).toHaveBeenCalledWith({ type: "set-metadata", payload: { attachments: [attachment] } });
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: "set-local-files", payload: [] });
    expect(onFilesAdopted).toHaveBeenCalledWith(new Map([[localFile.previewUrl, attachment]]), { canReplace: false });
  });

  it("reports uploaded files a save moved onto the memo", async () => {
    const localFile = { previewUrl: "blob:uploaded" };
    const attachment = { name: "attachments/uploaded" };
    mocks.localFiles = [localFile];
    mocks.memoSave.mockImplementation(async (_state, options) => {
      options.onFileUploaded(localFile, attachment);
      return { hasChanges: true, memoName: "memos/saved" };
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const onFilesAdopted = vi.fn();
    const { result } = renderHook(
      () => useMemoSave({ discardDraft: vi.fn(), background: true, onBackgroundSaved: vi.fn(), onFilesAdopted }),
      { wrapper },
    );

    await act(async () => result.current());

    expect(onFilesAdopted).toHaveBeenCalledWith(new Map([[localFile.previewUrl, attachment]]), { canReplace: true });
  });

  it("blocks another save while pending and preserves the draft for a failed save's retry", async () => {
    let failSave!: (error: Error) => void;
    mocks.memoSave.mockReturnValueOnce(new Promise((_resolve, reject) => (failSave = reject)));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const onConfirm = vi.fn();
    const discardDraft = vi.fn();
    const { result } = renderHook(() => useMemoSave({ discardDraft, onConfirm }), { wrapper });
    let pending!: Promise<void>;
    act(() => {
      pending = result.current();
    });
    await act(async () => result.current());
    expect(mocks.memoSave).toHaveBeenCalledOnce();
    expect(mocks.saving).toBe(true);

    await act(async () => {
      failSave(new Error("offline"));
      await pending;
    });
    expect(mocks.saving).toBe(false);
    expect(discardDraft).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalledWith({ type: "reset" });

    mocks.memoSave.mockResolvedValueOnce({ hasChanges: true, memoName: "memos/retried" });
    await act(async () => result.current());
    expect(mocks.memoSave).toHaveBeenCalledTimes(2);
    expect(onConfirm).toHaveBeenCalledWith("memos/retried");
    expect(discardDraft).toHaveBeenCalledOnce();
  });

  it("clears the new memo hoist after editing that memo", async () => {
    mocks.newMemoName = "memos/new";
    mocks.memoSave.mockResolvedValue({ hasChanges: true, memoName: "memos/new" });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useMemoSave({ memoName: "memos/new", discardDraft: vi.fn() }), { wrapper });

    await act(async () => result.current());

    expect(mocks.newMemoName).toBeNull();
  });

  it("preserves the new memo hoist when editing another memo", async () => {
    mocks.newMemoName = "memos/new";
    mocks.memoSave.mockResolvedValue({ hasChanges: true, memoName: "memos/existing" });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useMemoSave({ memoName: "memos/existing", discardDraft: vi.fn() }), { wrapper });

    await act(async () => result.current());

    expect(mocks.newMemoName).toBe("memos/new");
  });

  it("preserves a newer marker created while the edit save is pending", async () => {
    mocks.newMemoName = "memos/new";
    let finishSave!: (value: { hasChanges: boolean; memoName: string }) => void;
    mocks.memoSave.mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve;
      }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useMemoSave({ memoName: "memos/new", discardDraft: vi.fn() }), { wrapper });

    await act(async () => {
      const save = result.current();
      mocks.newMemoName = "memos/newer";
      finishSave({ hasChanges: true, memoName: "memos/new" });
      await save;
    });

    expect(mocks.newMemoName).toBe("memos/newer");
  });

  it("preserves the new memo hoist when the edit has no changes", async () => {
    mocks.newMemoName = "memos/new";
    mocks.memoSave.mockResolvedValue({ hasChanges: false, memoName: "memos/new" });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useMemoSave({ memoName: "memos/new", discardDraft: vi.fn() }), { wrapper });

    await act(async () => result.current());

    expect(mocks.markNewMemo).not.toHaveBeenCalled();
  });

  it("commits an explicit save when an auto-save already persisted the memo", async () => {
    mocks.memoSave.mockResolvedValue({ hasChanges: false, memoName: "memos/saved" });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const discardDraft = vi.fn();
    const { result } = renderHook(() => useMemoSave({ memoName: "memos/saved", discardDraft, onConfirm, onCancel, alreadySaved: true }), {
      wrapper,
    });

    await act(async () => result.current());

    expect(onConfirm).toHaveBeenCalledWith("memos/saved");
    expect(onCancel).not.toHaveBeenCalled();
    expect(discardDraft).toHaveBeenCalledOnce();
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: "reset" });
  });

  it("stamps an untouched default create time with the time of saving", async () => {
    vi.useFakeTimers({ now: new Date(2026, 9, 6, 13, 17, 40), toFake: ["Date"] });
    try {
      // Derived when the day was selected; the same reference stays in state across saves.
      const defaultCreateTime = new Date(2026, 9, 1, 13, 17, 23);
      mocks.timestamps = { createTime: defaultCreateTime, updateTime: defaultCreateTime };
      mocks.memoSave.mockResolvedValue({ hasChanges: true, memoName: "memos/new" });
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
      const { result } = renderHook(() => useMemoSave({ defaultCreateTime, discardDraft: vi.fn() }), { wrapper });

      await act(async () => result.current());
      vi.setSystemTime(new Date(2026, 9, 6, 13, 17, 55));
      await act(async () => result.current());

      const sent = mocks.memoSave.mock.calls.map(([state]) => state.timestamps.createTime as Date);
      expect(sent[0]).toEqual(new Date(2026, 9, 1, 13, 17, 40));
      expect(sent[1]).toEqual(new Date(2026, 9, 1, 13, 17, 55));
      expect(defaultCreateTime).toEqual(new Date(2026, 9, 1, 13, 17, 23));
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["online", "editor.saved"],
    ["unreachable", "offline.on-device"],
  ] as const)("preserves a manual time and reports where the memo was saved when %s", async (status, title) => {
    vi.spyOn(reachability, "getReachability").mockReturnValue(status);
    const addToast = vi.spyOn(toast, "add");
    const defaultCreateTime = new Date(2026, 9, 1, 13, 17, 23);
    const edited = new Date(2026, 8, 20, 9, 30, 0);
    mocks.timestamps = { createTime: edited, updateTime: edited };
    mocks.memoSave.mockResolvedValue({ hasChanges: true, memoName: "memos/new" });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useMemoSave({ defaultCreateTime, spaceTitle: "Work", discardDraft: vi.fn() }), { wrapper });

    await act(async () => result.current());

    expect(mocks.memoSave.mock.calls[0][0].timestamps.createTime).toBe(edited);
    expect(mocks.markNewMemo).toHaveBeenCalledWith(null);
    expect(addToast).toHaveBeenCalledWith({ title, description: expect.stringContaining("Work · "), type: "success" });
  });

  it("does not hold the in-place composer after saving a new memo", async () => {
    mocks.memoSave.mockResolvedValue({ hasChanges: true, memoName: "memos/new" });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const onConfirm = vi.fn();
    const { result } = renderHook(() => useMemoSave({ discardDraft: vi.fn(), onConfirm }), { wrapper });

    await act(async () => result.current());

    expect(mocks.dispatch).toHaveBeenCalledWith({ type: "reset" });
    expect(onConfirm).toHaveBeenCalledWith("memos/new");
  });
});
