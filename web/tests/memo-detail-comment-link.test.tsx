import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { type InfiniteData, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoKeys } from "@/hooks/useMemoQueries";
import { DEFAULT_LIST_MEMOS_PAGE_SIZE as PAGE } from "@/lib/constants";
import { extractMemoIdFromName } from "@/lib/resource-names";
import MemoDetail from "@/pages/MemoDetail";
import { State } from "@/types/proto/api/common_pb";
import { type Memo, MemoSchema } from "@/types/proto/api/memo_service_pb";

const service = vi.hoisted(() => ({ getMemo: vi.fn(), listMemos: vi.fn() }));

vi.mock("@/connect", () => ({ memoServiceClient: service }));
vi.mock("@/hooks/useOutbox", () => ({ usePendingComments: () => [] }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ currentUser: { name: "users/alice" }, isInitialized: true }) }));
vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ isInitialized: true }) }));
vi.mock("@/contexts/AppSidebarContext", () => ({ useAppSidebar: () => ({ setMemoDetail: vi.fn() }) }));
vi.mock("@/contexts/SpaceContext", () => ({ useSpaceRole: () => undefined }));
// The body is rebuilt when the comments arrive, as the real one is.
vi.mock("@/components/MemoView", () => ({
  default: () => (
    <h2 key={Math.random()} id="body-heading">
      Body heading
    </h2>
  ),
}));
vi.mock("@/components/MemoCommentSection", () => ({
  default: ({ comments }: { comments: Memo[] }) =>
    comments.map((comment) => (
      <p key={comment.name} id={extractMemoIdFromName(comment.name)}>
        {comment.content}
      </p>
    )),
}));
vi.mock("@/contexts/MentionResolutionContext", () => ({
  MentionResolutionProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));

const PARENT = "memos/parent";
const comment = (id: string, parent = PARENT, state = State.NORMAL) =>
  create(MemoSchema, { name: `memos/${id}`, content: `${id} comment`, parent, state });

/** Three pages of comments, newest first: c40 to c1. */
const thread = Array.from({ length: PAGE * 2 + 8 }, (_, index) => `c${PAGE * 2 + 8 - index}`);
const SECOND_PAGE = String(PAGE);
const THIRD_PAGE = String(PAGE * 2);
const elsewhere = [comment("other", "memos/another"), comment("archived", PARENT, State.ARCHIVED)];
let failingPage = "";
let pages: string[] = [];
let lookups = 0;
let answer = Promise.resolve();

const page = (token: string) => {
  const start = Number(token);
  const end = start + PAGE;
  return { memos: thread.slice(start, end).map((id) => comment(id)), nextPageToken: end < thread.length ? String(end) : "" };
};

const openLink = (fragment: string) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/${PARENT}${fragment && `#${fragment}`}`]}>
        <Link to="#c38">Next link</Link>
        <Routes>
          <Route path="/memos/:uid" element={<MemoDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
};
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

describe("<MemoDetail> link to a comment", () => {
  const scrollIntoView = Element.prototype.scrollIntoView;
  let scrolledTo: string[] = [];
  let lastBehavior: unknown;

  beforeEach(() => {
    failingPage = "";
    pages = [];
    lookups = 0;
    answer = Promise.resolve();
    scrolledTo = [];
    Element.prototype.scrollIntoView = function (options) {
      scrolledTo.push(this.id);
      lastBehavior = (options as ScrollIntoViewOptions).behavior;
    };
    service.getMemo.mockImplementation(async ({ name }: { name: string }) => {
      if (name === PARENT) return create(MemoSchema, { name: PARENT, content: "Plan", commentCount: thread.length });
      const memo = elsewhere.find((item) => item.name === name);
      if (!memo) throw new ConnectError("memo not found", Code.NotFound);
      return memo;
    });
    service.listMemos.mockImplementation(async ({ filter, pageToken }: { filter: string; pageToken: string }) => {
      if (!filter.startsWith("parent ==")) {
        lookups++;
        return { memos: thread.filter((id) => filter.includes(`"memos/${id}"`)).map((id) => comment(id)) };
      }
      pages.push(pageToken);
      await answer;
      if (pageToken && pageToken === failingPage) throw new ConnectError("down", Code.Internal);
      return page(pageToken);
    });
  });

  afterEach(() => {
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  it("loads the thread up to a comment on a later page and scrolls to it once", async () => {
    openLink("c20");

    await waitFor(() => expect(scrolledTo).toEqual(["c20"]));
    await settle();
    expect(pages).toEqual(["", SECOND_PAGE]);
    expect(scrolledTo).toEqual(["c20"]);
  });

  it("goes on past the second page", async () => {
    openLink("c1");

    await waitFor(() => expect(scrolledTo).toEqual(["c1"]));
    expect(pages).toEqual(["", SECOND_PAGE, THIRD_PAGE]);
  });

  it.each(["old-heading", "other", "archived"])("loads no further page for #%s, which is not in the thread", async (fragment) => {
    openLink(fragment);

    await screen.findByText("c40 comment");
    await settle();
    expect(pages).toEqual([""]);
    expect(scrolledTo).toEqual([]);
  });

  it.each(["", "c39", "memo-comments", "comments"])("looks nothing up for '%s', which needs no further page", async (fragment) => {
    openLink(fragment);

    await screen.findByText("c40 comment");
    await settle();
    expect(pages).toEqual([""]);
    expect(lookups).toBe(0);
  });

  it("scrolls smoothly from one linked comment to the next", async () => {
    openLink("c39");
    await waitFor(() => expect(scrolledTo).toEqual(["c39"]));

    fireEvent.click(screen.getByText("Next link"));
    await waitFor(() => expect(scrolledTo).toEqual(["c39", "c38"]));
    expect(lastBehavior).toBe("smooth");
  });

  it("does not pull the reader back when newer comments push the comment off the page later", async () => {
    const client = openLink("c25");
    await waitFor(() => expect(scrolledTo).toEqual(["c25"]));
    await settle();

    thread.unshift("new");
    await act(() => client.invalidateQueries({ queryKey: memoKeys.comments(PARENT) }));
    await settle();
    thread.shift();
    expect(document.getElementById("c25")).toBeNull();
    expect(pages).toEqual(["", ""]);
    expect(scrolledTo).toEqual(["c25"]);
  });

  it("scrolls once to a heading while the comments still load", async () => {
    let release = () => {};
    answer = new Promise((resolve) => {
      release = resolve;
    });
    openLink("body-heading");
    await waitFor(() => expect(scrolledTo).toEqual(["body-heading"]));

    release();
    await screen.findByText("c40 comment");
    await settle();
    expect(scrolledTo).toEqual(["body-heading"]);
  });

  it("stops at a page that fails to load", async () => {
    failingPage = SECOND_PAGE;
    openLink("c1");

    await screen.findByText("c40 comment");
    await settle();
    expect(pages).toEqual(["", SECOND_PAGE]);
  });

  describe("when the browser shows its saved copy of the thread first", () => {
    /** Opens the link with the first answer held back, and a copy with these pages on screen meanwhile. */
    const openWithSavedCopy = async (fragment: string, copy: ReturnType<typeof page>[]) => {
      let release = () => {};
      answer = new Promise((resolve) => {
        release = resolve;
      });
      const client = openLink(fragment);
      await waitFor(() => expect(pages).toEqual([""]));
      const saved: InfiniteData<unknown> = { pages: copy, pageParams: ["", SECOND_PAGE, THIRD_PAGE].slice(0, copy.length) };
      act(() => {
        client.setQueryData([...memoKeys.comments(PARENT), "infinite", PAGE], saved);
      });
      await settle();
      return release;
    };
    const wholeThread = ["", SECOND_PAGE, THIRD_PAGE].map(page);

    it("scrolls at once, and again after the first answer took the comment off the page", async () => {
      const release = await openWithSavedCopy("c20", wholeThread);
      expect(scrolledTo).toEqual(["c20"]);
      expect(lastBehavior).toBe("smooth");

      release();
      await waitFor(() => expect(scrolledTo).toEqual(["c20", "c20"]));
      expect(lastBehavior).toBe("instant");
      await settle();
      expect(pages).toEqual(["", SECOND_PAGE]);
      expect(scrolledTo).toHaveLength(2);
    });

    it("does the same for a comment that was among the newest when the copy was saved", async () => {
      const release = await openWithSavedCopy("c20", [page(SECOND_PAGE)]);
      expect(scrolledTo).toEqual(["c20"]);

      release();
      await waitFor(() => expect(scrolledTo).toEqual(["c20", "c20"]));
    });

    it("does not scroll again to a comment that the first answer brings back", async () => {
      const release = await openWithSavedCopy("c39", wholeThread);
      expect(scrolledTo).toEqual(["c39"]);

      release();
      await waitFor(() => expect(document.getElementById("c1")).toBeNull());
      await settle();
      expect(scrolledTo).toEqual(["c39"]);
    });

    it("waits for the first answer before it loads another page", async () => {
      const release = await openWithSavedCopy("c20", [page("")]);
      expect(pages).toEqual([""]);

      release();
      await waitFor(() => expect(scrolledTo).toEqual(["c20"]));
      expect(pages).toEqual(["", SECOND_PAGE]);
    });
  });
});
