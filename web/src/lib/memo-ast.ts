import {
  type Block,
  type ContentSource,
  type Doc,
  footnotes,
  type InlineNode,
  isPlainTextBlock,
  isTextBlock,
  type MarkdownOptions,
  type MarkdownSyntax,
  math,
  mentions,
  parseAst,
  parseMarkdown,
  type Root,
  type Span,
  scanMentions,
  scanTags,
  type TagScanner,
  type TreeNode,
  tags,
  visit,
} from "@usememos/editor";

/**
 * The memo Markdown dialect, shared by the composer and the read-only memo view
 * so a memo reads the same while editing and after saving: a single newline is
 * a line break, and setext headings are off, so a line
 * followed by `---` stays a paragraph and a divider.
 */
export const MEMO_MARKDOWN: MarkdownOptions = { breaks: true, setext: false };

/**
 * The syntax the memo extensions add (math, footnotes, and the escapes of tags and
 * mentions), for parsing outside an editor. `memoExtensions` in memo-markdown renders it.
 */
export const MEMO_SYNTAX: readonly MarkdownSyntax[] = [math(), footnotes(), tags(), mentions()].flatMap((extension) =>
  extension.markdown ? [extension.markdown] : [],
);

/** A memo's syntax tree, as the composer and the memo view read it. */
export const parseMemoAst = (markdown: string): Root => parseAst(markdown, { ...MEMO_MARKDOWN, syntax: MEMO_SYNTAX });

/**
 * Calls `visitor` for every node in document order, as `visit` does, and gives an inline
 * node the content source its `pos` counts from (its paragraph's or heading's, or its
 * table cell's), for `sourceRange`.
 */
export const visitWithSource = (root: Root, visitor: (node: TreeNode, source?: ContentSource) => void): void => {
  const walk = (nodes: readonly InlineNode[], source: ContentSource | undefined) => {
    for (const inline of nodes) visit(inline, (node) => visitor(node, source));
  };
  visit(root, (node) => {
    visitor(node);
    if (node.type === "paragraph" || node.type === "heading") {
      walk(node.children, node.source);
      return false;
    }
    if (node.type === "table") {
      node.rows.forEach((row, r) => row.forEach((cell, c) => walk(cell, node.sources?.[r]?.[c])));
      return false;
    }
  });
};

/** Whether a span is literal text for tags: not code, raw HTML, a link, an image, or an extension token. */
const isLiteralSpan = (span: Span): boolean =>
  Boolean(span.link || span.image || span.token || span.marks.includes("code") || span.marks.includes("html"));

/** The inline containers of a block: its content, or every table cell. */
function* blockContainers(block: Block): Generator<readonly Span[]> {
  if (block.type === "table") {
    for (const row of block.rows) for (const cell of row) yield cell;
    return;
  }
  if (isTextBlock(block) && !isPlainTextBlock(block)) yield block.content;
}

/**
 * Matches of `scan` in a document, without the trigger, in order and without
 * duplicates. Each run of text with one format is scanned on its own, as the
 * editor's `tags()` and `mentions()` highlighting does, so code, links and
 * other literal text never count.
 */
const collectMatches = (blocks: readonly Block[], scan: TagScanner): string[] => {
  const found = new Set<string>();
  for (const block of blocks) {
    for (const content of blockContainers(block)) {
      for (const span of content) {
        if (isLiteralSpan(span)) continue;
        for (const range of scan(span.text, 0, span.text.length)) found.add(span.text.slice(range.from + 1, range.to));
      }
    }
  }
  return [...found];
};

/** Tags written in a document, as highlighted: `#work/project` gives `work/project`. */
export const collectTags = (blocks: readonly Block[]): string[] => collectMatches(blocks, scanTags);

/** Parses a memo the way the composer and the memo view read it. */
export const parseMemoMarkdown = (markdown: string): Doc => parseMarkdown(markdown, { ...MEMO_MARKDOWN, syntax: MEMO_SYNTAX });

/**
 * Usernames a memo mentions, as the memo view highlights them: `@name` outside code,
 * links and other literal text. Only these need resolving to profile links.
 */
export const extractMentionUsernames = (markdown: string): string[] =>
  markdown.includes("@") ? collectMatches(parseMemoMarkdown(markdown).blocks, scanMentions) : [];

/** Match appendTagHierarchy on the server, including ancestors matched by legacy patterns. */
export function extractMemoTags(markdown: string): string[] {
  if (!markdown.includes("#")) return [];
  const tags = new Set<string>();
  for (const rawTag of collectTags(parseMemoMarkdown(markdown).blocks)) {
    const tag = rawTag.normalize("NFC");
    for (let i = tag.indexOf("/"); i !== -1; i = tag.indexOf("/", i + 1)) tags.add(tag.slice(0, i));
    tags.add(tag);
  }
  return [...tags];
}
