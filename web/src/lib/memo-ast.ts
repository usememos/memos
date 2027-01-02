import {
  type ContentSource,
  type Doc,
  footnotes,
  type InlineNode,
  type MarkdownOptions,
  type MarkdownSyntax,
  math,
  mentions,
  parseAst,
  parseMarkdown,
  type Root,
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

/** The label of a footnote definition, `[^label]:`, and the indent of the lines after it. */
const FOOTNOTE_LABEL = /^\[\^(?:[^\]\s\\]|\\.)+\]:[ \t]*/;
const FOOTNOTE_INDENT = /\n(?: {1,4}|\t)/g;

/** Adds the runs of plain text in `markdown` to `runs`, each with one format, without code, links and other literal text. */
const collectTextRuns = (markdown: string, runs: string[]) => {
  let previous: TreeNode | undefined;
  let previousParent: TreeNode | undefined;
  visit(parseMemoAst(markdown), (node, ancestors) => {
    const parent = ancestors.at(-1);
    // An `@` written as an entity is a text node of its own, and the text node after it continues its run.
    // Table cells share the table as their parent, but each cell's text starts at 0.
    const continues = previous?.type === "text" && previousParent === parent && node.type === "text" && node.pos?.from !== 0;
    previous = node;
    previousParent = parent;
    if (node.type === "link" || node.type === "image") return false;
    if (node.type === "text") {
      if (continues) runs[runs.length - 1] += node.value;
      else runs.push(node.value);
    }
    // The tree keeps a footnote definition as written; its text is Markdown of its own.
    if (node.type === "raw" && node.name === "footnote" && FOOTNOTE_LABEL.test(node.value)) {
      collectTextRuns(node.value.replace(FOOTNOTE_LABEL, "").replace(FOOTNOTE_INDENT, "\n"), runs);
    }
  });
};

/**
 * Matches of `scan` in a memo, without the trigger, in order and without
 * duplicates. Each run of text with one format is scanned on its own, as the
 * editor's `tags()` and `mentions()` highlighting does, so code, links and
 * other literal text never count. Read from the syntax tree, since the editor's
 * blocks keep nested structure, such as a quote in a quote, as raw Markdown,
 * which the editor renders with its tags and mentions.
 */
const collectMatches = (markdown: string, scan: TagScanner): string[] => {
  const runs: string[] = [];
  collectTextRuns(markdown, runs);
  return [...new Set(runs.flatMap((run) => Array.from(scan(run, 0, run.length), ({ from, to }) => run.slice(from + 1, to))))];
};

/** Tags written in a memo, as highlighted: `#work/project` gives `work/project`. */
export const collectTags = (markdown: string): string[] => collectMatches(markdown, scanTags);

/** Parses a memo the way the composer and the memo view read it. */
export const parseMemoMarkdown = (markdown: string): Doc => parseMarkdown(markdown, { ...MEMO_MARKDOWN, syntax: MEMO_SYNTAX });

/**
 * Usernames a memo mentions, as the memo view highlights them: `@name` outside code,
 * links and other literal text. Only these need resolving to profile links.
 */
export const extractMentionUsernames = (markdown: string): string[] =>
  /[@&]/.test(markdown) ? collectMatches(markdown, scanMentions) : [];

/** Match appendTagHierarchy on the server, including ancestors matched by legacy patterns. */
export function extractMemoTags(markdown: string): string[] {
  if (!markdown.includes("#")) return [];
  const tags = new Set<string>();
  for (const tag of collectTags(markdown)) {
    for (let i = tag.indexOf("/"); i !== -1; i = tag.indexOf("/", i + 1)) tags.add(tag.slice(0, i));
    tags.add(tag);
  }
  return [...tags];
}
