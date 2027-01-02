import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { type InfiniteData, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type ReactNode, type Ref, useImperativeHandle, useRef } from "react";
import { Link, MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoCommentSectionHandle } from "@/components/MemoCommentSection";
import MemoOutline from "@/components/MemoDetailSidebar/MemoOutline";
import { memoKeys } from "@/hooks/useMemoQueries";
import { DEFAULT_LIST_MEMOS_PAGE_SIZE as PAGE } from "@/lib/constants";
import { extractMemoIdFromName } from "@/lib/resource-names";
import MemoDetail from "@/pages/MemoDetail";
import { State } from "@/types/proto/api/common_pb";
import { type Memo, MemoSchema } from "@/types/proto/api/memo_service_pb";

const service = vi.hoisted(() => ({ getMemo: vi.fn(), getSharedMemo: vi.fn(), listMemos: vi.fn() }));
const sidebar = vi.hoisted(() => ({ setMemoDetail: vi.fn() }));
const showErrorToast = vi.hoisted(() => vi.fn());

vi.mock("@/connect", () => ({ memoServiceClient: service }));
vi.mock("@/lib/toast", () => ({ showErrorToast }));
vi.mock("@/hooks/useOutbox", () => ({ usePendingComments: () => [] }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ currentUser: { name: "users/alice" }, isInitialized: true }) }));
vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ isInitialized: true }) }));
vi.mock("@/contexts/AppSidebarContext", () => ({ useAppSidebar: () => sidebar }));
vi.mock("@/contexts/SpaceContext", () => ({ useSpaceRole: () => undefined }));
// The body is rebuilt when the comments arrive, as the real one is.
vi.mock("@/components/MemoView", () => ({
  default: () => (
    <div data-memo-content data-memo-name="memos/parent">
      <h2 key={Math.random()} id="body-heading">
        Body heading
      </h2>
      <sup className="mbe-footnote-ref">Footnote</sup>
      <button type="button" className="mbe-footnote-backref">
        Back from footnote
      </button>
    </div>
  ),
}));
vi.mock("@/components/MemoCommentSection", () => ({
  default: ({ comments, ref }: { comments: Memo[]; ref: Ref<MemoCommentSectionHandle> }) => {
    const sectionRef = useRef<HTMLElement>(null);
    useImperativeHandle(ref, () => ({
      openEditor: async () => {},
      scrollIntoView: () => sectionRef.current?.scrollIntoView({ behavior: "smooth" }),
    }));
    return (
      <section ref={sectionRef} id="memo-comments">
        <textarea className="memo-editor-root" aria-label="New comment" />
        {comments.map((comment) => (
          <p key={comment.name} id={extractMemoIdFromName(comment.name)}>
            {comment.content}
          </p>
        ))}
      </section>
    );
  },
}));
vi.mock("@/contexts/MentionResolutionContext", () => ({
  MentionResolutionProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key, translate: (key: string) => key }));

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

const commentsKey = [...memoKeys.comments(PARENT), "infinite", PAGE];
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const BackButton = () => {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      Back
    </button>
  );
};
const openLink = (fragment: string, path = PARENT, client = newClient()) => {
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/${path}${fragment && `#${fragment}`}`]}>
        <Link to="#c38">Next link</Link>
        <Link to="#memo-comments">Comments link</Link>
        <Link to="#c20">Link to c20</Link>
        <BackButton />
        <MemoOutline headings={[{ text: "Outline heading", level: 2, slug: "body-heading" }]} memoName={PARENT} />
        <Routes>
          <Route path="/memos/:uid" element={<MemoDetail />} />
          <Route path="/memos/shares/:token" element={<MemoDetail />} />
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
    showErrorToast.mockClear();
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
    service.getSharedMemo.mockImplementation(async () => create(MemoSchema, { name: PARENT, content: "Plan" }));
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
    expect(scrolledTo).toHaveLength(fragment ? 1 : 0);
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

  it("reports a page that fails to load once, and goes on when the memo is opened again", async () => {
    failingPage = SECOND_PAGE;
    const client = openLink("c1");

    await screen.findByText("c40 comment");
    await settle();
    expect(pages).toEqual(["", SECOND_PAGE]);
    act(() => {
      client.setQueryData(memoKeys.detail(PARENT), create(MemoSchema, { name: PARENT, content: "Edited plan" }));
    });
    await settle();
    expect(showErrorToast.mock.calls).toEqual([["down"]]);

    cleanup();
    failingPage = "";
    openLink("c1", PARENT, client);
    await waitFor(() => expect(scrolledTo).toEqual(["c1"]));
    expect(showErrorToast).toHaveBeenCalledTimes(1);
  });

  it("tries a page that failed once more each time the link is followed again", async () => {
    failingPage = SECOND_PAGE;
    openLink("c20");
    await waitFor(() => expect(showErrorToast).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByText("Link to c20"));
    await waitFor(() => expect(showErrorToast).toHaveBeenCalledTimes(2));
    await settle();
    expect(pages).toEqual(["", SECOND_PAGE, SECOND_PAGE]);
    expect(showErrorToast).toHaveBeenCalledTimes(2);

    failingPage = "";
    fireEvent.click(screen.getByText("Link to c20"));
    await waitFor(() => expect(scrolledTo).toEqual(["c20"]));
  });

  it("still scrolls when the reader only tabs past an outline heading", async () => {
    openLink("c20");
    await screen.findByText("Body heading");
    act(() => screen.getByText("Outline heading").closest("a")?.focus());

    await waitFor(() => expect(scrolledTo).toEqual(["c20"]));
  });

  it.each([
    ["an outline heading", () => fireEvent.click(screen.getByText("Outline heading")), ["body-heading"]],
    ["a footnote", () => fireEvent.click(screen.getByText("Footnote")), []],
    ["the place a footnote leads back to", () => fireEvent.click(screen.getByText("Back from footnote")), []],
    ["a new comment", () => act(() => screen.getByLabelText("New comment").focus()), []],
  ])("leaves the reader at %s, until the link is followed again", async (_, goThere, scrolledThere) => {
    let release = () => {};
    answer = new Promise((resolve) => {
      release = resolve;
    });
    openLink("c20");
    await screen.findByText("Body heading");
    goThere();

    release();
    await screen.findByText("c40 comment");
    await settle();
    expect(pages).toEqual([""]);
    expect(scrolledTo).toEqual(scrolledThere);

    fireEvent.click(screen.getByText("Link to c20"));
    await waitFor(() => expect(scrolledTo).toEqual([...scrolledThere, "c20"]));
  });

  it("scrolls to the comment on Back, also after the reader left it for a footnote", async () => {
    openLink("c39");
    await waitFor(() => expect(scrolledTo).toEqual(["c39"]));
    fireEvent.click(screen.getByText("Footnote"));
    fireEvent.click(screen.getByText("Next link"));
    await waitFor(() => expect(scrolledTo).toEqual(["c39", "c38"]));

    fireEvent.click(screen.getByText("Back"));
    await waitFor(() => expect(scrolledTo).toEqual(["c39", "c38", "c39"]));
  });

  it.each(["onCommentsOpen", "onCommentCreate"])(
    "stays at the comment section after %s, until the link is followed again",
    async (action) => {
      let release = () => {};
      answer = new Promise((resolve) => {
        release = resolve;
      });
      openLink("c1");
      await waitFor(() => expect(pages).toEqual([""]));
      fireEvent.click(await screen.findByText("Link to c20"));
      act(() => sidebar.setMemoDetail.mock.lastCall?.[0][action]());
      expect(scrolledTo).toEqual(["memo-comments"]);

      release();
      await screen.findByText("c40 comment");
      await settle();
      expect(pages).toEqual([""]);
      expect(scrolledTo).toEqual(["memo-comments"]);

      fireEvent.click(screen.getByText("Link to c20"));
      await waitFor(() => expect(scrolledTo).toEqual(["memo-comments", "c20"]));
    },
  );

  it("scrolls to the comment section on Back, also after the sidebar opened it there", async () => {
    openLink("memo-comments");
    await screen.findByText("c38 comment");
    act(() => sidebar.setMemoDetail.mock.lastCall?.[0].onCommentsOpen());
    fireEvent.click(screen.getByText("Next link"));
    await waitFor(() => expect(scrolledTo).toEqual(["memo-comments", "memo-comments", "c38"]));

    fireEvent.click(screen.getByText("Back"));
    await waitFor(() => expect(scrolledTo).toEqual(["memo-comments", "memo-comments", "c38", "memo-comments"]));
  });

  it("loads no comments on a share page, which does not show them", async () => {
    const client = newClient();
    client.setQueryData(commentsKey, { pages: [page("")], pageParams: [""] });
    openLink("c20", "memos/shares/token", client);

    await screen.findByText("Body heading");
    await settle();
    expect(pages).toEqual([]);
    expect(lookups).toBe(0);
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
        client.setQueryData(commentsKey, saved);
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

    it("scrolls each time the reader goes back and forth before the first answer", async () => {
      await openWithSavedCopy("c20", wholeThread);
      fireEvent.click(screen.getByText("Comments link"));
      await waitFor(() => expect(scrolledTo).toEqual(["c20", "memo-comments"]));

      fireEvent.click(screen.getByText("Link to c20"));
      await waitFor(() => expect(scrolledTo).toEqual(["c20", "memo-comments", "c20"]));

      fireEvent.click(screen.getByText("Comments link"));
      await waitFor(() => expect(scrolledTo).toEqual(["c20", "memo-comments", "c20", "memo-comments"]));
    });

    it("scrolls to a comment on screen when its link is followed again from the comment section", async () => {
      const release = await openWithSavedCopy("c38", wholeThread);
      act(() => sidebar.setMemoDetail.mock.lastCall?.[0].onCommentsOpen());
      fireEvent.click(screen.getByText("Next link"));
      await waitFor(() => expect(scrolledTo).toEqual(["c38", "memo-comments", "c38"]));

      release();
      await waitFor(() => expect(document.getElementById("c1")).toBeNull());
      await settle();
      expect(scrolledTo).toHaveLength(3);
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
