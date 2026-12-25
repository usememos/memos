import { Editor } from "@usememos/editor";
import { afterEach, describe, expect, it } from "vitest";
import { MEMO_MARKDOWN } from "@/lib/memo-ast";
import { MEMO_CLIPBOARD_MARKDOWN_MIME, markdownToPlainText, memoExtensions, memoResolveUrl } from "@/lib/memo-markdown";

const editors: Editor[] = [];

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  editors.splice(0).forEach((editor) => editor.destroy());
  document.body.replaceChildren();
});

function createEditor(content = "", options: { editable?: boolean; mode?: "rich" | "source" } = {}) {
  const root = document.createElement("div");
  document.body.append(root);
  const editor = new Editor({
    element: root,
    content,
    editable: options.editable ?? true,
    mode: options.mode ?? "rich",
    markdown: MEMO_MARKDOWN,
    extensions: memoExtensions(),
    resolveUrl: memoResolveUrl(),
  });
  editors.push(editor);
  if (options.editable !== false) {
    editor.focus();
  }
  return { editor, root };
}

class MockDataTransfer {
  private readonly store = new Map<string, string>();
  readonly files: File[] = [];

  get types(): readonly string[] {
    return [...this.store.keys()];
  }

  getData(type: string): string {
    return this.store.get(type) ?? "";
  }

  setData(type: string, value: string): void {
    this.store.delete(type);
    this.store.set(type, value);
  }

  clearData(type?: string): void {
    if (type === undefined) {
      this.store.clear();
    } else {
      this.store.delete(type);
    }
  }
}

function dispatchClipboard(root: HTMLElement, type: "copy" | "cut" | "paste", data = new MockDataTransfer()) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: data });
  root.dispatchEvent(event);
  return data;
}

describe("markdownToPlainText", () => {
  it("strips Markdown markers while preserving visible memo text", () => {
    const markdown = [
      "# Title",
      "",
      "Some **bold** *italic* ~~strike~~ `code` [link](https://example.com) #tag @alice ![photo](https://example.com/a.png) ![](https://example.com/b.png) \\*literal\\*",
      "",
      "Line 1",
      "Line 2",
      "",
      "- Bullet one",
      "- [x] Task done",
      "",
      "1. Buy",
      "2. Sell",
      "   - Nested",
      "3. Ship",
      "",
      "> Quoted text",
      "",
      "---",
      "",
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
      "```ts",
      "const **x** = 1;",
      "```",
    ].join("\n");

    expect(markdownToPlainText(markdown)).toBe(
      [
        "Title",
        "",
        "Some bold italic strike code link #tag @alice photo  *literal*",
        "",
        "Line 1\nLine 2",
        "",
        "Bullet one\nTask done\n\n1. Buy\n2. Sell\n  Nested\n3. Ship",
        "",
        "Quoted text",
        "",
        "A\tB\n1\t2",
        "",
        "const **x** = 1;",
      ].join("\n"),
    );
  });

  it("strips math delimiters and emits footnote labels while keeping code and raw text literal", () => {
    expect(markdownToPlainText("Inline $x+1$ and $$x^2$$ with `$y$` and <span>raw</span> ![alt](https://example.com/a.png)")).toBe(
      "Inline x+1 and x^2 with $y$ and <span>raw</span> alt",
    );
    expect(markdownToPlainText("Note[^a] and text[^1]")).toBe("Notea and text1");
    expect(markdownToPlainText("Run $$$x+y$$$ and nested $$a$b$$ end")).toBe("Run x+y and nested a$b end");
    expect(markdownToPlainText("Escaped note[^a\\]]")).toBe("Escaped notea]");
  });

  it("strips math block fences from copied plain text", () => {
    expect(markdownToPlainText("Before\n\n$$\nx^2\n$$\n\nAfter")).toBe("Before\n\nx^2\n\nAfter");
  });
});

describe("memo plain-text clipboard", () => {
  it("copies visible plain text without markers or HTML styling from a read-only memo", () => {
    const { editor, root } = createEditor("Hello **example** [docs](https://example.com) `inline`", { editable: false });
    editor.setSelection({ anchor: { block: 0, offset: 6 }, focus: { block: 0, offset: 13 } });

    const data = dispatchClipboard(root, "copy");

    expect(data.getData("text/plain")).toBe("example");
    expect(data.getData("text/html")).toBe("");
    expect(data.types).not.toContain("text/html");
    expect(data.getData(MEMO_CLIPBOARD_MARKDOWN_MIME)).toBe("**example**");

    editor.commands.selectAll();
    const fullData = dispatchClipboard(root, "copy");
    expect(fullData.getData("text/plain")).toBe("Hello example docs inline");
    expect(fullData.getData("text/html")).toBe("");
  });

  it("copies multi-block memos as readable plain text without Markdown syntax", () => {
    const markdown = [
      "# Heading",
      "",
      "- First item",
      "- [ ] Second item",
      "",
      "> A quote",
      "",
      "![cover](https://example.com/cover.png)",
      "",
      "---",
    ].join("\n");
    const { editor, root } = createEditor(markdown, { editable: false });
    editor.commands.selectAll();

    const data = dispatchClipboard(root, "copy");

    expect(data.getData("text/plain")).toBe(["Heading", "", "First item\nSecond item", "", "A quote", "", "cover"].join("\n"));
    expect(data.getData("text/html")).toBe("");
  });

  it("preserves literal markdown-like characters when copying from inside a code block", () => {
    const { editor, root } = createEditor("```\n**not bold** $x$\n```", { editable: false });
    editor.setSelection({ anchor: { block: 0, offset: 0 }, focus: { block: 0, offset: 16 } });

    const data = dispatchClipboard(root, "copy");

    expect(data.getData("text/plain")).toBe("**not bold** $x$");
    expect(data.getData("text/html")).toBe("");
  });

  it("copies plain text from an active browser DOM selection in a read-only memo", () => {
    const { root } = createEditor("Hello **example** world", { editable: false });
    const strongText = root.querySelector("strong")?.firstChild;
    expect(strongText).not.toBeNull();
    window.getSelection()?.setBaseAndExtent(strongText!, 0, strongText!, "example".length);

    const data = dispatchClipboard(root, "copy");

    expect(data.getData("text/plain")).toBe("example");
    expect(data.getData("text/html")).toBe("");
    expect(data.getData(MEMO_CLIPBOARD_MARKDOWN_MIME)).toBe("**example**");
  });

  it("preserves Markdown formatting when copying and pasting between Memos editors", () => {
    const source = createEditor("Before **example** after", { editable: false });
    source.editor.setSelection({ anchor: { block: 0, offset: 7 }, focus: { block: 0, offset: 14 } });
    const data = dispatchClipboard(source.root, "copy");

    const richTarget = createEditor("");
    dispatchClipboard(richTarget.root, "paste", data);
    expect(richTarget.editor.getMarkdown()).toBe("**example**\n");
    expect(richTarget.root.querySelector("strong")?.textContent).toBe("example");

    const sourceTarget = createEditor("", { mode: "source" });
    dispatchClipboard(sourceTarget.root, "paste", data);
    expect(sourceTarget.editor.getMarkdown()).toBe("**example**");
  });

  it("inserts plain text on Mod+Shift+V even when Memos markdown is on the clipboard", () => {
    const source = createEditor("**example**", { editable: false });
    source.editor.commands.selectAll();
    const data = dispatchClipboard(source.root, "copy");

    const target = createEditor("");
    target.root.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, metaKey: true, shiftKey: true, bubbles: true }));
    dispatchClipboard(target.root, "paste", data);

    expect(target.root.querySelector("strong")).toBeNull();
    expect(target.editor.getMarkdown()).toBe("example\n");
  });

  it("inserts plain text when pasting into a code block inside Memos", () => {
    const source = createEditor("**example**", { editable: false });
    source.editor.commands.selectAll();
    const data = dispatchClipboard(source.root, "copy");

    const target = createEditor("```\n\n```");
    target.editor.setSelection({ anchor: { block: 0, offset: 0 }, focus: { block: 0, offset: 0 } });
    dispatchClipboard(target.root, "paste", data);

    expect(target.editor.getMarkdown()).toContain("example");
    expect(target.editor.getMarkdown()).not.toContain("**example**");
  });

  it("inserts plain text when pasting into inline code inside Memos", () => {
    const source = createEditor("**example**", { editable: false });
    source.editor.commands.selectAll();
    const data = dispatchClipboard(source.root, "copy");

    const target = createEditor("`literal`");
    target.editor.setSelection({ anchor: { block: 0, offset: 3 }, focus: { block: 0, offset: 3 } });
    dispatchClipboard(target.root, "paste", data);

    expect(target.root.querySelectorAll("code")).toHaveLength(1);
    expect(target.root.querySelector("code")?.textContent).toBe("litexampleeral");
    expect(target.root.querySelector("strong")).toBeNull();
  });

  it("strips fences on block-selected code block copy while preserving code block on Memos paste", () => {
    const source = createEditor("```ts\nconst x = 1;\n```");
    source.editor.commands.selectBlocks();

    const data = dispatchClipboard(source.root, "copy");

    expect(data.getData("text/plain")).toBe("const x = 1;");
    expect(data.getData("text/html")).toBe("");
    expect(data.getData(MEMO_CLIPBOARD_MARKDOWN_MIME)).toContain("```ts");

    const target = createEditor("");
    dispatchClipboard(target.root, "paste", data);
    expect(target.editor.getMarkdown()).toBe("```ts\nconst x = 1;\n```\n");
  });

  it("omits custom markdown MIME for plain URLs so pasting over selected text linkifies it", () => {
    const source = createEditor("https://example.com");
    source.editor.commands.selectAll();
    const data = dispatchClipboard(source.root, "copy");

    expect(data.getData("text/plain")).toBe("https://example.com");
    expect(data.getData(MEMO_CLIPBOARD_MARKDOWN_MIME)).toBe("");

    const target = createEditor("notes");
    target.editor.setSelection({ anchor: { block: 0, offset: 0 }, focus: { block: 0, offset: 5 } });
    dispatchClipboard(target.root, "paste", data);

    expect(target.root.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
    expect(target.root.textContent).toBe("notes");
  });

  it("keeps raw Markdown in text/plain when copying in source mode", () => {
    const { editor, root } = createEditor("**example**", { mode: "source" });
    editor.setSelection({ anchor: { block: 0, offset: 0 }, focus: { block: 0, offset: 11 } });

    const data = dispatchClipboard(root, "copy");

    expect(data.getData("text/plain")).toBe("**example**");
  });

  it("writes plain text and removes HTML styling when cutting in rich mode", () => {
    const { editor, root } = createEditor("**example** rest");
    editor.setSelection({ anchor: { block: 0, offset: 0 }, focus: { block: 0, offset: 7 } });

    const data = dispatchClipboard(root, "cut");

    expect(data.getData("text/plain")).toBe("example");
    expect(data.getData("text/html")).toBe("");
    expect(data.getData(MEMO_CLIPBOARD_MARKDOWN_MIME)).toBe("**example**");
    expect(editor.getMarkdown()).toBe("rest");
  });

  it("strips Markdown syntax when cutting a range spanning a code block and a paragraph", () => {
    const { editor, root } = createEditor("```\ncode **x**\n```\n\n**after**");
    editor.setSelection({ anchor: { block: 0, offset: 5 }, focus: { block: 1, offset: 5 } });

    const data = dispatchClipboard(root, "cut");

    expect(data.getData("text/plain")).toBe("**x**\n\nafter");
    expect(data.getData("text/html")).toBe("");
    expect(data.getData(MEMO_CLIPBOARD_MARKDOWN_MIME)).toContain("**after**");
  });

  it("resets ordered list counters when crossing into or out of a blockquote", () => {
    expect(markdownToPlainText("1. Outside\n\n> 1. Inside\n> 2. Second")).toBe("1. Outside\n\n1. Inside\n2. Second");
    expect(markdownToPlainText("> 1. Quoted\n\n1. After")).toBe("1. Quoted\n\n1. After");
  });

  it("inserts literal text on non-Latin Mod+Shift+V even when text/plain contains Markdown syntax", () => {
    const source = createEditor("```\n**not bold**\n```", { editable: false });
    source.editor.setSelection({ anchor: { block: 0, offset: 0 }, focus: { block: 0, offset: 12 } });
    const data = dispatchClipboard(source.root, "copy");

    const target = createEditor("");
    target.root.dispatchEvent(new KeyboardEvent("keydown", { key: "М", code: "KeyV", ctrlKey: true, shiftKey: true, bubbles: true }));
    dispatchClipboard(target.root, "paste", data);

    expect(target.root.querySelector("strong")).toBeNull();
    expect(target.editor.getMarkdown()).toBe("\\*\\*not bold\\*\\*\n");
  });

  it("clears Mod+Shift+V intent on keyup and focusout so a later paste keeps formatting", () => {
    const source = createEditor("**example**", { editable: false });
    source.editor.commands.selectAll();
    const data = dispatchClipboard(source.root, "copy");

    const target = createEditor("");
    target.root.dispatchEvent(new KeyboardEvent("keydown", { key: "v", code: "KeyV", ctrlKey: true, shiftKey: true, bubbles: true }));
    target.root.dispatchEvent(new KeyboardEvent("keyup", { key: "v", code: "KeyV", ctrlKey: true, shiftKey: true, bubbles: true }));
    dispatchClipboard(target.root, "paste", data);
    expect(target.root.querySelector("strong")?.textContent).toBe("example");

    const second = createEditor("");
    second.root.dispatchEvent(new KeyboardEvent("keydown", { key: "v", code: "KeyV", ctrlKey: true, shiftKey: true, bubbles: true }));
    second.root.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    dispatchClipboard(second.root, "paste", data);
    expect(second.root.querySelector("strong")?.textContent).toBe("example");
  });

  it("replaces a block-selected code block when pasting copied Markdown formatting", () => {
    const source = createEditor("**example**", { editable: false });
    source.editor.commands.selectAll();
    const data = dispatchClipboard(source.root, "copy");

    const target = createEditor("```ts\nconst x = 1;\n```\n\nsecond block");
    target.editor.setSelection({ anchor: { block: 0, offset: 0 }, focus: { block: 1, offset: 6 } });
    target.editor.commands.selectBlocks();
    dispatchClipboard(target.root, "paste", data);

    expect(target.root.querySelector("pre")).toBeNull();
    expect(target.root.querySelector(".mbe-block-selected")).toBeNull();
    expect(target.root.querySelector("strong")?.textContent).toBe("example");
    expect(target.editor.getMarkdown()).toBe("**example**");
  });

  it("inserts literal plain text at the caret in the middle of a paragraph on Mod+Shift+V", () => {
    const data = new MockDataTransfer();
    data.setData("text/plain", "**raw**");
    data.setData(MEMO_CLIPBOARD_MARKDOWN_MIME, "**raw**");

    const target = createEditor("hello world");
    target.editor.setSelection({ anchor: { block: 0, offset: 5 }, focus: { block: 0, offset: 5 } });
    target.root.dispatchEvent(new KeyboardEvent("keydown", { key: "v", code: "KeyV", ctrlKey: true, shiftKey: true, bubbles: true }));
    dispatchClipboard(target.root, "paste", data);

    expect(target.root.querySelector("strong")).toBeNull();
    expect(target.editor.getMarkdown()).toBe("hello\\*\\*raw\\*\\* world");
  });

  it("does not fall back to rich paste when Mod+Shift+V runs with empty text/plain", () => {
    const data = new MockDataTransfer();
    data.setData(MEMO_CLIPBOARD_MARKDOWN_MIME, "**example**");

    const target = createEditor("");
    target.root.dispatchEvent(new KeyboardEvent("keydown", { key: "v", code: "KeyV", ctrlKey: true, shiftKey: true, bubbles: true }));
    dispatchClipboard(target.root, "paste", data);

    expect(target.editor.getMarkdown()).toBe("");
  });

  it("does not add a backslash before dollar signs when copying plain commands (#6683)", () => {
    const readOnly = createEditor("rm -rf $(brew --cache)", { editable: false });
    readOnly.editor.commands.selectAll();
    expect(dispatchClipboard(readOnly.root, "copy").getData("text/plain")).toBe("rm -rf $(brew --cache)");

    const editable = createEditor("rm -rf $(brew --cache)", { editable: true });
    editable.editor.commands.selectAll();
    expect(dispatchClipboard(editable.root, "copy").getData("text/plain")).toBe("rm -rf $(brew --cache)");
  });
});
