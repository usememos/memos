import { Code, ConnectError } from "@connectrpc/connect";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoBlurProvider, useMemoBlur, useMemoBlurs } from "@/contexts/MemoBlurContext";
import { memoKeys } from "@/hooks/useMemoQueries";
import { matchesBlurRule, tagBlurKey, tagRuleLabel } from "@/lib/tag";

const api = vi.hoisted(() => ({ listMemos: vi.fn(), getMemo: vi.fn() }));
vi.mock("@/connect", () => ({ memoServiceClient: api }));
const auth = vi.hoisted(() => ({
  currentUser: { name: "users/alice" },
  isUserSettingsInitialized: true,
  userTagsSetting: { tags: {} as Record<string, { blurContent: boolean }> },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));

const parent = { name: "memos/root", content: "", tags: ["work/client"] };
const child = { name: "memos/child", content: "", tags: [], parent: parent.name };
const journal = { ...child, name: "memos/journal", tags: ["journal"] };
function setup() {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <MemoBlurProvider>{children}</MemoBlurProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
  return { client, wrapper };
}

describe("memo blur", () => {
  beforeEach(() => {
    api.listMemos.mockReset();
    api.getMemo.mockReset();
    auth.currentUser = { name: "users/alice" };
    auth.isUserSettingsInitialized = true;
    auth.userTagsSetting = { tags: { "work/client": { blurContent: false }, work: { blurContent: true }, journal: { blurContent: true } } };
  });
  it("matches slash descendants and full patterns independently of exact color entries", () => {
    expect(matchesBlurRule("work/client/review", "work")).toBe(true);
    expect(matchesBlurRule("workshop", "work")).toBe(false);
    expect(matchesBlurRule("work", "work/.*")).toBe(false);
    expect(matchesBlurRule("work/client", "work/.*")).toBe(true);
    expect(matchesBlurRule("mywork/client", "work/.*")).toBe(false);
    expect(tagRuleLabel(tagBlurKey("C++"))).toBe("#C++");
    expect(tagRuleLabel("work/.*")).toBe("work/.*");
    expect(matchesBlurRule("C++/api", tagBlurKey("C++"))).toBe(true);
    expect(matchesBlurRule("a-b", tagBlurKey("a.b"))).toBe(false);
    // A rule saved decomposed still covers the NFC tag.
    expect(matchesBlurRule("caf\u00e9", "cafe\u0301")).toBe(true);
    expect(matchesBlurRule("caf\u00e9/client", "cafe\u0301")).toBe(true);
    expect(matchesBlurRule("caf\u00e9/client", "cafe\u0301/.*")).toBe(true);
    expect(matchesBlurRule("caf\u00e9++", tagBlurKey("cafe\u0301++"))).toBe(true);
    // A generated key saved with mixed NFC/NFD spellings still covers the
    // normalized tag and its slash descendants.
    const mixedKey = "caf\u00e9-re\u0301sume\u0301\\+\\+(/.*)?";
    expect(matchesBlurRule("caf\u00e9-r\u00e9sum\u00e9++", mixedKey)).toBe(true);
    expect(matchesBlurRule("caf\u00e9-r\u00e9sum\u00e9++/client", mixedKey)).toBe(true);
    expect(matchesBlurRule("caf\u00e9-r\u00e9sum\u00e9++x", mixedKey)).toBe(false);
    // A saved regex mixing NFC and NFD literals still covers the tag.
    expect(matchesBlurRule("caf\u00e9/r\u00e9sum\u00e9", "caf\u00e9/re\u0301sume\u0301.*")).toBe(true);
    expect(matchesBlurRule("caf\u00e9/r\u00e9sum\u00e9/client", "caf\u00e9/re\u0301sume\u0301.*")).toBe(true);
    expect(matchesBlurRule("cafe/resume", "caf\u00e9/re\u0301sume\u0301.*")).toBe(false);
    expect(matchesBlurRule("caf\u00e9/r\u00e9sum\u00e9", "cafe\u0301/r\u00e9sume\u0301.*")).toBe(true);
    // Accented capture group names are identifiers, not literals.
    expect(matchesBlurRule("caf\u00e9/caf\u00e9", "(?<caf\u00e9>caf\u00e9)/\\k<caf\u00e9>")).toBe(true);
    // Character classes and quantifier operands keep their original meaning.
    expect(matchesBlurRule("cafe", "caf[e\u0301]")).toBe(true);
    expect(matchesBlurRule("cafe", "cafe\u0301?")).toBe(true);
    expect(matchesBlurRule("caf\u00e9", "cafe\u0301?")).toBe(true);
  });
  it("lets a parent control its thread and clears even nested independent reveals", () => {
    const { client, wrapper } = setup();
    const nested = { ...journal, name: "memos/nested", parent: journal.name };
    client.setQueryData(memoKeys.list({}), [parent, child, journal, nested]);
    const { result } = renderHook(
      () => ({
        root: useMemoBlur(parent),
        child: useMemoBlur(child, { thread: parent.name }),
        journal: useMemoBlur(journal, { thread: parent.name }),
        nested: useMemoBlur(nested, { thread: journal.name }),
      }),
      { wrapper },
    );
    expect(result.current.root.hidden).toBe(true);
    expect(result.current.child).toEqual({ hidden: true });
    expect(result.current.journal).toEqual({ hidden: true });
    act(() => result.current.root.toggle?.());
    expect(result.current.child.hidden).toBe(false);
    expect(result.current.journal.hidden).toBe(true);
    act(() => result.current.journal.toggle?.());
    act(() => result.current.nested.toggle?.());
    expect(result.current.nested.hidden).toBe(false);
    act(() => result.current.root.toggle?.());
    expect(result.current.journal).toEqual({ hidden: true });
    act(() => result.current.root.toggle?.());
    expect(result.current.journal.hidden).toBe(true);
    act(() => result.current.journal.toggle?.());
    expect(result.current.nested.hidden).toBe(true);
    expect(api.listMemos).not.toHaveBeenCalled();
  });
  it("reveals a standalone reply locally, preserves it on remount, and resets it on navigation, account and rule changes", () => {
    const { client, wrapper } = setup();
    client.setQueryData(memoKeys.list({}), [parent, child]);
    const { result, rerender } = renderHook(
      (mounted) => ({
        reply: useMemoBlur(mounted ? child : undefined),
        root: useMemoBlur(parent),
        go: useNavigate(),
      }),
      { wrapper, initialProps: true },
    );
    act(() => result.current.reply.toggle?.());
    expect(result.current.root.hidden).toBe(true);
    rerender(false);
    rerender(true);
    expect(result.current.reply.hidden).toBe(false);
    act(() => result.current.go("/next"));
    expect(result.current.reply.hidden).toBe(true);
    act(() => result.current.reply.toggle?.());
    auth.currentUser = { name: "users/bob" };
    rerender(true);
    expect(result.current.reply.hidden).toBe(true);
    act(() => result.current.reply.toggle?.());
    auth.userTagsSetting = { tags: { "work/.*": { blurContent: true } } };
    rerender(true);
    expect(result.current.reply.hidden).toBe(true);
  });
  it("covers unknown sources, batches lookups and follows parent edits", async () => {
    const { client, wrapper } = setup();
    api.listMemos.mockResolvedValue({ memos: [child, parent] });
    const { result } = renderHook(() => useMemoBlurs([parent.name, child.name]), { wrapper });
    expect(result.current.get(child.name)).toEqual({ hidden: true });
    await waitFor(() => expect(result.current.get(child.name)?.toggle).toBeDefined());
    expect(api.listMemos).toHaveBeenCalledOnce();
    act(() => {
      client.setQueryData(memoKeys.detail(parent.name), { ...parent, tags: [] });
    });
    expect(result.current.get(child.name)?.hidden).toBe(false);
  });
  it.each([Code.PermissionDenied, Code.NotFound])("keeps readable replies independent of an unavailable parent (%s)", async (code) => {
    const { wrapper } = setup();
    api.listMemos.mockResolvedValue({ memos: [] });
    api.getMemo.mockRejectedValue(new ConnectError("unavailable", code));
    const { result } = renderHook(() => useMemoBlurs([child, journal, parent.name]), { wrapper });
    expect(result.current.get(child.name)).toEqual({ hidden: true });
    await waitFor(() => expect(result.current.get(child.name)?.hidden).toBe(false));
    expect(result.current.get(parent.name)).toEqual({ hidden: true });
    expect(result.current.get(journal.name)?.hidden).toBe(true);
    act(() => result.current.get(journal.name)?.toggle?.());
    expect(result.current.get(journal.name)?.hidden).toBe(false);
  });
  it("leaves a failed preview covered and retries on a new visit", async () => {
    const { client, wrapper } = setup();
    api.listMemos.mockRejectedValue(new Error("offline"));
    const { result, unmount } = renderHook(() => useMemoBlurs([parent.name, child]), { wrapper });
    await waitFor(() => expect(client.getQueryState(memoKeys.lookup(parent.name))?.status).toBe("error"), { timeout: 5000 });
    expect(result.current.get(parent.name)).toEqual({ hidden: true });
    expect(result.current.get(child.name)).toEqual({ hidden: true });
    unmount();
    api.listMemos.mockResolvedValue({ memos: [parent] });
    const next = renderHook(() => useMemoBlur(parent.name), { wrapper });
    await waitFor(() => expect(next.result.current.toggle).toBeDefined());
  });
  it("distinguishes pending settings from no rules without any lookups", () => {
    auth.isUserSettingsInitialized = false;
    auth.userTagsSetting = { tags: {} };
    const { wrapper } = setup();
    const { result, rerender } = renderHook(() => useMemoBlur(parent.name), { wrapper });
    expect(result.current.hidden).toBe(true);
    auth.isUserSettingsInitialized = true;
    rerender();
    expect(result.current.hidden).toBe(false);
    expect(api.listMemos).not.toHaveBeenCalled();
  });
});
