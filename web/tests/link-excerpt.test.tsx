import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import LinkMetadataCard from "@/components/MemoEditor/view/LinkMetadataCard";

const url = "https://info.cern.ch/hypertext/WWW/History.html";
const memo = "memos/owner";
const metadata = { url, title: "History", description: "", image: "" };
vi.mock("@/hooks/useMemoQueries", () => ({ useLinkMetadata: () => ({ data: metadata, isSuccess: true }) }));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));
vi.mock("@/connect", () => ({ getRequestToken: async () => "local-session" }));
vi.mock("@/lib/offline/reachability", () => ({ reachabilityFetch: (...args: Parameters<typeof fetch>) => fetch(...args) }));
vi.mock("@/hooks/useReachability", () => ({ useReachability: () => "online" }));

function setup(ownerMemo?: string, available = true) {
  const request = vi.fn(async (_path: string, init: RequestInit) => {
    const data = JSON.parse(String(init.body));
    return Response.json(data.confirmed ? { excerpt: "A suggested description" } : { available });
  });
  vi.stubGlobal("fetch", request);
  const client = new QueryClient();
  const editMemo = vi.fn();
  const view = (enabled = true) => (
    <QueryClientProvider client={client}>
      <div onDoubleClick={editMemo}>
        <LinkMetadataCard ownerMemo={ownerMemo} url={metadata.url} enabled={enabled} fallback={null} />
      </div>
    </QueryClientProvider>
  );
  const { rerender } = render(view());
  return { request, editMemo, refresh: (enabled = true) => rerender(view(enabled)) };
}

afterEach(() => {
  metadata.description = "";
  metadata.url = url;
  vi.unstubAllGlobals();
});

describe("Context.dev description", () => {
  it("only probes locally before consent and keeps the suggestion editable", async () => {
    const { request } = setup(memo);
    fireEvent.click(await screen.findByRole("button", { name: /Context.dev/ }));
    expect(await screen.findByText(url)).toBeTruthy();
    expect(screen.getByText("memo.context-confirm")).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("common.confirm"));
    const input = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
    expect(input.value).toBe("A suggested description");
    fireEvent.change(input, { target: { value: "My private edit" } });
    expect(input.value).toBe("My private edit");
    expect(request.mock.calls.map(([path, init]) => [path, JSON.parse(String(init.body))])).toEqual([
      ["/api/link-excerpt", { memo, url, confirmed: false }],
      ["/api/link-excerpt", { memo, url, confirmed: true }],
    ]);
  });

  it("keeps double-clicks in the excerpt dialog out of the memo editor", async () => {
    const { editMemo } = setup(memo);
    fireEvent.click(await screen.findByRole("button", { name: /Context.dev/ }));
    fireEvent.click(await screen.findByText("common.confirm"));
    const input = await screen.findByRole("textbox");
    expect(fireEvent.doubleClick(input)).toBe(true);
    expect(editMemo).not.toHaveBeenCalled();
  });

  it("counts Unicode characters the same way as the server", async () => {
    const { request } = setup(memo);
    fireEvent.click(await screen.findByRole("button", { name: /Context.dev/ }));
    const excerpt = "𠮷".repeat(200);
    request.mockResolvedValueOnce(Response.json({ excerpt }));
    fireEvent.click(await screen.findByText("common.confirm"));
    expect(((await screen.findByRole("textbox")) as HTMLTextAreaElement).value).toBe(excerpt);
  });

  it("aborts an in-flight request on close and never resubmits it on reopen", async () => {
    const { request } = setup(memo);
    fireEvent.click(await screen.findByRole("button", { name: /Context.dev/ }));
    request.mockImplementationOnce(
      (_path, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")), { once: true });
        }),
    );
    const confirm = await screen.findByText("common.confirm");
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByText("common.cancel"));
    expect(request.mock.calls[1][1].signal?.aborted).toBe(true);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Context.dev/ }));
    expect(await screen.findByText("common.confirm")).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not request a suggestion on cancel", async () => {
    const { request } = setup(memo);
    fireEvent.click(await screen.findByRole("button", { name: /Context.dev/ }));
    fireEvent.click(await screen.findByText("common.cancel"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("hides the action when the server has disabled it", async () => {
    const { request } = setup(memo, false);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps read-only views local", () => {
    expect(setup().request).not.toHaveBeenCalled();
  });

  it("preserves native descriptions and skips disabled previews and signed links", () => {
    metadata.description = "Native text";
    const { request, refresh } = setup(memo);
    expect(screen.getByText("Native text")).toBeTruthy();
    metadata.description = "";
    refresh(false);
    metadata.url = url + "?token=private";
    refresh();
    expect(request).not.toHaveBeenCalled();
  });
});
