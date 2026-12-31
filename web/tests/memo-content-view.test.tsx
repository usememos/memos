import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Editor } from "@usememos/editor";
import { createRef } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoMarkdown } from "@/components/MemoEditor/MemoMarkdown";
import { MemoContentView } from "@/components/MemoEditor/view/MemoContentView";

const state = vi.hoisted(() => ({
  linkPreview: true,
  resolved: new Set<string>(),
  tagsSetting: undefined as unknown,
  filters: [] as { factor: string; value: string }[],
  addFilter: vi.fn(),
  removeFilter: vi.fn(),
  navigateTo: vi.fn(),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ userTagsSetting: state.tagsSetting, userGeneralSetting: { theme: "default" } }),
}));

vi.mock("@/contexts/MemoFilterContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/contexts/MemoFilterContext")>()),
  useMemoFilterContext: () => ({
    getFiltersByFactor: (factor: string) => state.filters.filter((filter) => filter.factor === factor),
    addFilter: state.addFilter,
    removeFilter: state.removeFilter,
  }),
}));

vi.mock("@/hooks/useDevicePreferences", () => ({
  useDevicePreferences: () => ({ linkPreview: state.linkPreview, doubleClickEdit: false }),
}));
vi.mock("@/contexts/MentionResolutionContext", () => ({ useResolvedMentionUsernames: () => state.resolved }));
vi.mock("@/hooks/useNavigateTo", () => ({ default: () => state.navigateTo }));
vi.mock("@/hooks/useNearViewport", () => ({ useNearViewport: () => ({ ref: () => {}, isNearViewport: true }) }));
vi.mock("@/hooks/useMemoQueries", () => ({
  useLinkMetadata: () => ({
    data: { url: "https://example.com", title: "Example Title", description: "An example site", image: "" },
    isSuccess: true,
  }),
}));

const renderMemo = (content: string, props: Partial<React.ComponentProps<typeof MemoContentView>> = {}, path = "/") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <MemoContentView content={content} memoName="memos/1" {...props} />
    </MemoryRouter>,
  );

beforeEach(() => {
  state.linkPreview = true;
  state.resolved = new Set();
  state.tagsSetting = undefined;
  state.filters = [];
});

describe("memo view", () => {
  it("shows the memo read-only", () => {
    const { container } = renderMemo("# Title\n\nSome **bold** text");
    const root = container.querySelector(".memo-content-root");
    expect(root).toHaveAttribute("aria-readonly", "true");
    expect(container.querySelector("h1")).toHaveTextContent("Title");
    expect(container.querySelector("strong")).toHaveTextContent("bold");
  });

  it("lets an owner tick a task, changing only its bracket", async () => {
    const onTaskToggle = vi.fn();
    const content = "- [ ] First\n- [x] Second\n\nNote";
    const { container } = renderMemo(content, { onTaskToggle });
    const checkbox = container.querySelector<HTMLInputElement>("input.mbe-checkbox");
    expect(checkbox).not.toBeDisabled();
    fireEvent.mouseDown(checkbox!);
    await waitFor(() => expect(onTaskToggle).toHaveBeenCalledWith("- [x] First\n- [x] Second\n\nNote"));
  });

  it("lets an owner tick a task in a quote, changing only its bracket", async () => {
    const onTaskToggle = vi.fn();
    const content = "- [ ] First\n\n> - [ ] Quoted\n>   - [ ] Nested";
    const { container } = renderMemo(content, { onTaskToggle });
    const checkboxes = container.querySelectorAll<HTMLInputElement>("input.mbe-checkbox");
    fireEvent.mouseDown(checkboxes[2]!);
    await waitFor(() => expect(onTaskToggle).toHaveBeenCalledWith("- [ ] First\n\n> - [ ] Quoted\n>   - [x] Nested"));
  });

  it("keeps tasks locked for readers", () => {
    const { container } = renderMemo("- [ ] First");
    expect(container.querySelector("input.mbe-checkbox")).toBeDisabled();
  });
});

describe("tags and mentions", () => {
  it("toggles the tag filter from a list", () => {
    renderMemo("Plan #work today");
    fireEvent.click(screen.getByText("#work"));
    expect(state.addFilter).toHaveBeenCalledWith({ factor: "tagSearch", value: "work" });
  });

  // The server names a tag without the code points the tag grammar ignores, so only that value finds its memos.
  it.each([
    ["a zero-width non-joiner inside, as Persian spells this plural", "#کتاب\u200cها", "کتابها"],
    ["a zero-width space pasted after it", "#meeting\u200b", "meeting"],
  ])("filters by the tag's value when it is written with %s", (_spelling, source, value) => {
    renderMemo(`Notes ${source} today`);
    fireEvent.click(screen.getByText(source));
    expect(state.addFilter).toHaveBeenCalledWith({ factor: "tagSearch", value });
  });

  it.each(["Enter", " "])("activates a focusable tag with %j without scrolling or bubbling", (key) => {
    const onKeyDown = vi.fn();
    const onTagClick = vi.fn();
    render(
      <div onKeyDown={onKeyDown}>
        <MemoMarkdown value="Plan #work today" onTagClick={onTagClick} />
      </div>,
    );
    const tag = screen.getByRole("button", { name: "#work" });
    expect(tag).toHaveAttribute("tabindex", "0");
    expect(tag).toHaveClass("mu-focus");
    tag.focus();
    expect(tag).toHaveFocus();
    expect(fireEvent.keyDown(tag, { key })).toBe(false);
    expect(onTagClick).toHaveBeenCalledTimes(key === "Enter" ? 1 : 0);
    fireEvent.keyDown(tag, { key, repeat: true });
    fireEvent.keyUp(tag, { key });
    expect(onTagClick).toHaveBeenCalledExactlyOnceWith("work");
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it("cancels Space activation when focus leaves the tag", () => {
    const onTagClick = vi.fn();
    render(<MemoMarkdown value="#work #life" onTagClick={onTagClick} />);
    const work = screen.getByRole("button", { name: "#work" });
    const life = screen.getByRole("button", { name: "#life" });
    work.focus();
    fireEvent.keyDown(work, { key: " " });
    life.focus();
    fireEvent.keyUp(life, { key: " " });
    expect(onTagClick).not.toHaveBeenCalled();
  });

  it("keeps tags as text without a click handler and while editing", () => {
    const onTagClick = vi.fn();
    const { rerender } = render(<MemoMarkdown value="#work" />);
    expect(screen.queryByRole("button", { name: "#work" })).not.toBeInTheDocument();

    rerender(<MemoMarkdown value="#work" onTagClick={onTagClick} />);
    expect(screen.getByRole("button", { name: "#work" })).toHaveAttribute("tabindex", "0");

    rerender(<MemoMarkdown value="#work" editable onTagClick={onTagClick} />);
    const tag = screen.getByText("#work");
    expect(tag).not.toHaveAttribute("role");
    expect(tag).not.toHaveAttribute("tabindex");
    fireEvent.keyDown(tag, { key: "Enter" });
    fireEvent.keyUp(tag, { key: " " });
    expect(onTagClick).not.toHaveBeenCalled();

    rerender(<MemoMarkdown value="#work" onTagClick={onTagClick} />);
    const button = screen.getByRole("button", { name: "#work" });
    fireEvent.keyDown(button, { key: "Enter" });
    expect(onTagClick).toHaveBeenCalledExactlyOnceWith("work");

    rerender(<MemoMarkdown value="#work" />);
    expect(screen.getByText("#work")).not.toHaveAttribute("tabindex");
  });

  it("uses the latest tag handler for keyboard activation", () => {
    const first = vi.fn();
    const latest = vi.fn();
    const { rerender } = render(<MemoMarkdown value="#work" onTagClick={first} />);
    rerender(<MemoMarkdown value="#work" onTagClick={latest} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "#work" }), { key: "Enter" });
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledExactlyOnceWith("work");
  });

  it("opens the collection filtered by the tag from a memo detail page", () => {
    renderMemo("Plan #work today", { parentPage: "/?creator=alice" }, "/memos/1");
    fireEvent.click(screen.getByText("#work"));
    expect(state.navigateTo).toHaveBeenCalledWith("/?creator=alice&filter=tagSearch%3Awork");
  });

  it("does not treat code or links as tags", () => {
    const { container } = renderMemo("`#code` [#link](/x) #real");
    expect(Array.from(container.querySelectorAll(".mbe-tag"), (tag) => tag.textContent)).toEqual(["#real"]);
  });

  it("links resolved mentions to the profile and leaves unknown ones as text", () => {
    state.resolved = new Set(["alice"]);
    const { container } = renderMemo("Hi @alice and @nobody");
    const [alice, nobody] = container.querySelectorAll<HTMLElement>(".mbe-mention");
    expect(alice).toHaveAttribute("data-resolved");
    expect(nobody).not.toHaveAttribute("data-resolved");
  });
});

describe("headings", () => {
  it("gives every heading the anchor the outline links to", () => {
    const { container } = renderMemo("# Intro\n\n## Dup\n\n##### Dup\n\n## Dup\n\n# 🎉🎉\n\n# Comments");
    expect(Array.from(container.querySelectorAll("h1, h2, h5"), (heading) => heading.id)).toEqual([
      "intro",
      "dup",
      "dup-1",
      "dup-2",
      "heading",
      "comments-1",
    ]);
  });
});

describe("code blocks", () => {
  it("highlights the code and has the editor's copy button", async () => {
    const { container } = renderMemo("```js\nconst value = 1;\n```");
    expect(container.querySelector(".mbe-code .mbe-code-copy")).toBeInTheDocument();
    expect(container.querySelector<HTMLInputElement>(".mbe-code-lang")?.value).toBe("js");
    expect(container.querySelector(".mbe-code code")).toHaveTextContent("const value = 1;");
    await waitFor(() => expect(container.querySelector(".mbe-code code .memos-code-token")).toHaveTextContent("const"));
  });

  it("keeps HTML literal in highlighted and plain code", async () => {
    const code = '<script data-test="x">&</script>';
    const content = ["html", "", "not-a-language"].map((language) => `\`\`\`${language}\n${code}\n\`\`\``).join("\n\n");
    const { container } = renderMemo(content);
    await waitFor(() => expect(container.querySelector(".memos-code-token")).not.toBeNull());
    expect(container.querySelectorAll(".mbe-code code")).toHaveLength(3);
    for (const block of container.querySelectorAll(".mbe-code code")) expect(block.textContent).toBe(code);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("[data-test]")).toBeNull();
  });

  it("highlights changed code while editing without changing the stored Markdown", async () => {
    const editorRef = createRef<Editor>();
    const onChange = vi.fn();
    const content = '```ts\nconst message = "😀中文";\n```';
    const { container, rerender } = render(<MemoMarkdown value={content} editable editorRef={editorRef} onChange={onChange} />);
    await waitFor(() => expect(container.querySelector(".memos-code-token")).not.toBeNull());
    expect(editorRef.current?.getMarkdown()).toBe(content);

    const updated = content.replace("message", "greeting");
    rerender(<MemoMarkdown value={updated} editable editorRef={editorRef} onChange={onChange} />);
    expect(container.querySelector(".mbe-code code")).toHaveTextContent('const greeting = "😀中文";');
    expect(editorRef.current?.getMarkdown()).toBe(updated);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("link previews", () => {
  it("shows a card for a paragraph that is only a bare link", async () => {
    renderMemo("https://example.com");
    await waitFor(() => expect(screen.getByText("Example Title")).toBeInTheDocument());
  });

  it("keeps the plain link when previews are off or the link has its own text", () => {
    state.linkPreview = false;
    const { container } = renderMemo("https://example.com\n\n[Example](https://example.com)");
    expect(screen.queryByText("Example Title")).not.toBeInTheDocument();
    expect(container.querySelectorAll("a")).toHaveLength(2);
  });
});

describe("raw HTML", () => {
  it("renders inline HTML through the sanitizer", async () => {
    const { container } = renderMemo('Press <kbd>Ctrl</kbd> <span onclick="x">now</span>');
    await waitFor(() => expect(container.querySelector("kbd")).toHaveTextContent("Ctrl"));
    expect(container.querySelector("[onclick]")).toBeNull();
    expect(container).not.toHaveTextContent("<kbd>");
  });

  it("renders disclosures once the sanitizer loads", async () => {
    const { container } = renderMemo("<details open><summary>Read <em>more</em></summary>\n\nSupporting text.\n\n</details>");
    await waitFor(() => expect(container.querySelector("details")).toHaveAttribute("open"));
    expect(container.querySelector("summary em")).toHaveTextContent("more");
    expect(screen.getByText("Supporting text.")).toBeInTheDocument();
  });

  it("renders Markdown between disclosure tags inside the one section", async () => {
    const { container } = renderMemo("<details>\n<summary>x</summary>\n\n**bold**\n\n</details>");
    expect(container.querySelectorAll(".mbe-details")).toHaveLength(1);
    expect(container.querySelector(".mbe-details")).toHaveTextContent("x");
    expect(container.querySelector("[data-in-section] strong")).toHaveTextContent("bold");
    expect(container).not.toHaveTextContent("<details>");
  });

  it("renders Markdown between HTML tags inside the one element", async () => {
    const { container } = renderMemo('<div align="center">\n\n**bold**\n\n</div>');
    await waitFor(() => expect(container.querySelector('div[align="center"] strong')).toHaveTextContent("bold"));
    expect(container.querySelectorAll('div[align="center"]')).toHaveLength(1);
    expect(container).not.toHaveTextContent("<div");
  });

  it("keeps trusted embeds, strips handlers and shows unsupported HTML as text", async () => {
    const { container } = renderMemo(
      '<iframe src="https://www.youtube.com/embed/abc123"></iframe>\n\n<iframe src="https://evil.example/embed"></iframe>\n\n<div onclick="alert(1)">hi</div>\n\n<script>alert(2)</script>',
    );
    await waitFor(() => expect(container.querySelector('iframe[src^="https://www.youtube.com/embed/abc123"]')).not.toBeNull());
    expect(container.querySelectorAll("iframe")).toHaveLength(1);
    expect(container.querySelector("[onclick]")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container).toHaveTextContent("hi");
    expect(container).toHaveTextContent("<script>alert(2)</script>");
    expect(container).toHaveTextContent('<iframe src="https://evil.example/embed"></iframe>');
  });

  it("shows disallowed HTML as literal text without losing content", async () => {
    const { container } = renderMemo("<script>alert(1)</script> 😀🎉 **加粗** `代码`");
    await waitFor(() => expect(container).toHaveTextContent("<script>alert(1)</script> 😀🎉 **加粗** `代码`"));
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("strong")).toBeNull();
  });

  it("shows script, style, svg and untrusted iframe as literal text and renders later Markdown", async () => {
    const content = [
      "<script>alert(1)</script>",
      "<style>p{}</style>",
      "<svg><circle></circle></svg>",
      '<iframe src="https://evil.example/embed"></iframe>',
      "**after** and `code`",
    ].join("\n\n");
    const { container } = renderMemo(content);
    await waitFor(() => expect(container).toHaveTextContent("<style>p{}</style>"));
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("style")).toBeNull();
    expect(container.querySelector("svg")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container).toHaveTextContent("<script>alert(1)</script>");
    expect(container).toHaveTextContent("<style>p{}</style>");
    expect(container).toHaveTextContent("<svg><circle></circle></svg>");
    expect(container).toHaveTextContent('<iframe src="https://evil.example/embed"></iframe>');
    expect(container.querySelector("strong")).toHaveTextContent("after");
    expect(container.querySelector("code")).toHaveTextContent("code");
  });

  it("keeps the original script tag and existing escapes when an owner ticks a task", async () => {
    const onTaskToggle = vi.fn();
    const content = "<script>alert(1)</script>\n\n`\\<script>`\n\n- [ ] First";
    const { container } = renderMemo(content, { onTaskToggle });
    fireEvent.mouseDown(container.querySelector<HTMLInputElement>("input.mbe-checkbox")!);
    await waitFor(() => expect(onTaskToggle).toHaveBeenCalledWith("<script>alert(1)</script>\n\n`\\<script>`\n\n- [x] First"));
  });

  it("ticks a task containing a script tag and preserves the original Markdown", async () => {
    const onTaskToggle = vi.fn();
    const content = "- [ ] <script>alert(1)</script>";
    const { container } = renderMemo(content, { onTaskToggle });
    fireEvent.mouseDown(container.querySelector<HTMLInputElement>("input.mbe-checkbox")!);
    await waitFor(() => expect(onTaskToggle).toHaveBeenCalledWith("- [x] <script>alert(1)</script>"));
  });

  it("ticks multiple tasks around a script block and preserves the original Markdown", async () => {
    const onTaskToggle = vi.fn();
    const content = "- [ ] A\n\n<script>alert(1)</script>\n\n- [ ] B";
    const { container } = renderMemo(content, { onTaskToggle });
    const boxes = container.querySelectorAll<HTMLInputElement>("input.mbe-checkbox");
    fireEvent.mouseDown(boxes[0]!);
    fireEvent.mouseDown(boxes[1]!);
    await waitFor(() => expect(onTaskToggle).toHaveBeenLastCalledWith("- [x] A\n\n<script>alert(1)</script>\n\n- [x] B"));
  });

  it("keeps a trusted iframe when data-src comes before src", async () => {
    const { container } = renderMemo('<iframe data-src="https://evil.example" src="https://www.youtube.com/embed/abc123"></iframe>');
    await waitFor(() => expect(container.querySelector('iframe[src^="https://www.youtube.com/embed/abc123"]')).not.toBeNull());
    expect(container).not.toHaveTextContent("<iframe");
  });

  it("shows all unsupported tags in one HTML block as literal text", async () => {
    const { container } = renderMemo("<script>a</script> <script>**bold**</script>");
    await waitFor(() => expect(container).toHaveTextContent("<script>a</script> <script>**bold**</script>"));
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("strong")).toBeNull();
  });

  it("preserves an unclosed inline tag without adding a closing tag or swallowing later Markdown", async () => {
    const content = "I mentioned <script> here.\n\nHere is **important** text.\n\n```html\n<script>alert(1)</script>\n```";
    const { container } = renderMemo(content);
    await waitFor(() => expect(container.querySelector("p")?.textContent).toBe("I mentioned <script> here."));
    expect(container.querySelector("strong")).toHaveTextContent("important");
    expect(container.querySelector(".mbe-code code")).toHaveTextContent("<script>alert(1)</script>");
  });

  it.each([
    "<SCRIPT  src='//cdn.example.org/a.js?x=1&y=2'></SCRIPT>",
    "<iframe src='//example.org/?a=1&b=2'></iframe>",
    "<svg><circle r='4'/></svg>",
    "<style>\n  p { color: red }",
    "<div><script>1</script><b>text</b></div>",
  ])("shows the original HTML block verbatim for %s", async (source) => {
    const { container } = renderMemo(source);
    await waitFor(() => expect(container.querySelector(".memo-content-root")?.textContent).toBe(source));
    expect(container.querySelector("script, iframe, svg, style, b")).toBeNull();
  });

  it("keeps a lone closing tag that the browser discards while parsing", async () => {
    const { container } = renderMemo("End with </script> here.");
    await waitFor(() => expect(container.querySelector("p")?.textContent).toBe("End with </script> here."));
  });

  it("shows inline tags as typed and keeps Markdown between them", async () => {
    const { container } = renderMemo("Use <SCRIPT>**bold**</SCRIPT> here.");
    await waitFor(() => expect(container.querySelector("p")?.textContent).toBe("Use <SCRIPT>bold</SCRIPT> here."));
    expect(container.querySelector("strong")).toHaveTextContent("bold");
    expect(container.querySelector("script")).toBeNull();
  });

  it("preserves unsupported inline tags alongside supported HTML in the editable preview", async () => {
    const editorRef = createRef<Editor>();
    const content = "Press <kbd>Esc</kbd> to close <STYLE> here.";
    const { container } = render(<MemoMarkdown value={content} editable editorRef={editorRef} />);
    await waitFor(() => expect(container.querySelector("p")?.textContent).toBe("Press Esc to close <STYLE> here."));
    expect(container.querySelector("kbd")).toHaveTextContent("Esc");
    expect(container.querySelector("style")).toBeNull();
    expect(editorRef.current?.getMarkdown()).toBe(content);
  });

  it("shows script bodies literally and preserves script source inside allowed HTML", async () => {
    const { container } = renderMemo(
      '<script>**alert(1)** <img src="https://img.example/a.png"></script>\n\n<div>\n<script>alert(2)</script>\n</div>',
    );
    await waitFor(() => expect(container).toHaveTextContent("<script>alert(2)</script>"));
    expect(container.querySelector("div script")).toBeNull();
    expect(container.querySelector("strong")).toBeNull();
    expect(container.querySelector('img[src="https://img.example/a.png"]')).toBeNull();
    expect(container).toHaveTextContent('<script>**alert(1)** <img src="https://img.example/a.png"></script>');
    expect(container).toHaveTextContent("<script>alert(2)</script>");
  });
});

describe("callouts and collapsible sections", () => {
  it("shows a GitHub alert as a callout with its type's icon", () => {
    const { container } = renderMemo("> [!WARNING]\n> Back up first.");
    const callout = container.querySelector('blockquote[data-callout="warning"]');
    expect(callout).toHaveTextContent("Back up first.");
    expect(callout).not.toHaveTextContent("[!WARNING]");
    expect(callout?.querySelector(".mbe-callout-icon")).toHaveAttribute("aria-label", "Warning");
  });

  it("renders a list inside a quote", () => {
    const { container } = renderMemo("> ✏️ **quick note**\n> * Item 1: check xyz\n> * Item 2: check abc");
    expect(container.querySelector("blockquote strong")).toHaveTextContent("quick note");
    expect(container.querySelectorAll(".mbe-list-item")).toHaveLength(2);
    expect(container).not.toHaveTextContent(">");
  });

  it("renders footnotes, quotes and code inside a collapsible section", () => {
    const { container } = renderMemo(
      "<details><summary>Test</summary>\n\n> **Tip** Test[^1]\n\n```\nSome code here\n```\n\n</details>\n\n[^1]: very important",
    );
    expect(container.querySelector(".mbe-details")).toHaveTextContent("Test");
    expect(container.querySelector("blockquote .mbe-footnote-ref")).toHaveTextContent("1");
    expect(container.querySelector(".mbe-code code")).toHaveTextContent("Some code here");
    expect(container).not.toHaveTextContent("<details>");
  });
});

describe("math", () => {
  it("renders formulas with KaTeX once it loads", async () => {
    const { container } = renderMemo("$L$ and\n\n$$\nx + y\n$$");
    await waitFor(() => expect(container.querySelector(".katex")).not.toBeNull());
    expect(container.querySelector(".katex-display")).not.toBeNull();
  });

  it("keeps currency dollars literal", async () => {
    const { container } = renderMemo("less than $1,000, and over $1,000 - owner");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(container.querySelector(".katex")).toBeNull();
    expect(container).toHaveTextContent("less than $1,000, and over $1,000 - owner");
  });
});

describe("footnotes", () => {
  it("shows a reference as a raised label and its definition as a note", () => {
    const { container } = renderMemo("Fact[^1]\n\n[^1]: The source.");
    expect(container.querySelector(".mbe-footnote-ref")).toHaveTextContent("1");
    expect(container.querySelector(".mbe-footnote")).toHaveTextContent("1The source.");
  });
});

describe("links", () => {
  it("scrolls to an in-memo anchor instead of opening a new tab", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const { container } = renderMemo("# Intro\n\n[back to top](#intro) [sms](sms:+44)");
    fireEvent.click(screen.getByText("back to top"));
    expect(scrollIntoView).toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(container.querySelector('a[href="sms:+44"]')).not.toBeNull();
  });

  it("keeps a link whose scheme hands off to another app", () => {
    const { container } = renderMemo("[vault](obsidian://open?vault=notes) [channel](slack://channel?team=T123)");
    expect(container.querySelector('a[href="obsidian://open?vault=notes"]')).not.toBeNull();
    expect(container.querySelector('a[href="slack://channel?team=T123"]')).not.toBeNull();
  });
});

describe("images", () => {
  it("loads relative and https images and drops other schemes", () => {
    const { container } = renderMemo("![a](/file/a.png) ![b](https://img.example/b.png) ![c](http://tracker.example/c.png)");
    const sources = Array.from(container.querySelectorAll("img"), (image) => image.getAttribute("src"));
    expect(sources[0]).toBe("/file/a.png");
    expect(sources[1]).toBe("https://img.example/b.png");
    expect(sources[2] ?? "").not.toContain("tracker.example");
    expect(container.querySelector("img")).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(container.querySelector("img")).toHaveAttribute("loading", "lazy");
  });
});
