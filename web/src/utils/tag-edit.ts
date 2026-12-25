import { type ContentSource, lineTable, pieceEnd, sourceRange, type TextNode } from "@usememos/editor";
import { parseMemoAst, visitWithSource } from "@/lib/memo-ast";
import { findTagMatches } from "@/utils/tag-grammar";

/** A tag as written in a memo. `from` and `to` are absent when it is not written as such, as in `#a&amp;b`. */
interface WrittenTag {
  value: string;
  from?: number;
  to?: number;
}

/** Whether `tag` is `parent` or under it: `work/project` is under `work`. */
export const isTagWithin = (tag: string, parent: string): boolean => tag === parent || tag.startsWith(`${parent}/`);

/** The offset in the text a node was parsed from, for an offset in its value. */
const offsetInContent = (node: TextNode, at: number): number | undefined => {
  if (!node.pos) return undefined;
  if (!node.pieces) return node.pos.from + at;
  const piece = node.pieces.find((candidate) => at >= candidate.at && at <= pieceEnd(candidate));
  return piece && piece.from + at - piece.at;
};

// The parser leaves a URL inside an open bracket as text. The server still reads it as a link.
const URL_BEFORE = /(?:https?:\/\/|www\.)\S*$/i;

/**
 * Finds the tags a memo shows, in order. Like the memo view and the server, it reads only literal text:
 * tags in code, links, images, raw HTML and URLs do not count.
 */
const findWrittenTags = (markdown: string): WrittenTag[] => {
  if (!markdown.includes("#")) return [];
  const lines = lineTable(markdown);
  const found: WrittenTag[] = [];
  const locate = (node: TextNode, source: ContentSource | undefined, from: number, to: number) => {
    // The last character is mapped on its own, so an end that touches an escape stays before it.
    const start = offsetInContent(node, from);
    const last = offsetInContent(node, to - 1);
    if (!source || start === undefined || last === undefined || last - start !== to - 1 - from) return undefined;
    return sourceRange(lines, source, { from: start, to: last + 1 });
  };
  visitWithSource(parseMemoAst(markdown), (node, source) => {
    if (node.type === "link" || node.type === "image") return false;
    if (node.type !== "text") return;
    for (const match of findTagMatches(node.value)) {
      if (URL_BEFORE.test(node.value.slice(0, match.from))) continue;
      const range = locate(node, source, match.from, match.to);
      found.push({ value: match.value, from: range?.from, to: range?.to });
    }
  });
  return found;
};

/** The tags written in a memo, without duplicates and without the ancestors they imply. */
export const listWrittenTags = (markdown: string): string[] => [...new Set(findWrittenTags(markdown).map(({ value }) => value))];

const isSpace = (character: string | undefined): boolean => character === " " || character === "\t";
const endsWord = (character: string | undefined): boolean =>
  character === undefined || /\s/.test(character) || (character !== "#" && /\p{P}/u.test(character));

/**
 * Joins the text before a removed tag and the text after it, without the space that only separated the tag from them.
 * Returns the text to keep before, and how much of the text after to skip.
 */
const joinAroundRemoved = (before: string, markdown: string, to: number): { before: string; skip: number } => {
  const line = before.slice(before.lastIndexOf("\n") + 1);
  // A line that holds only markers, such as `- [ ] `, needs their space.
  const hasText = /[^\s>*+\-\d.)[\]#]/.test(line);
  if (!hasText && (line === "" || isSpace(line.at(-1)))) return { before, skip: isSpace(markdown[to]) ? 1 : 0 };
  if (isSpace(line.at(-1)) && endsWord(markdown[to])) return { before: before.slice(0, -1), skip: 0 };
  return { before, skip: 0 };
};

/** The formatting of a memo, in order. Text, paragraphs and line breaks are left out: a removed tag can take those with it. */
const listFormatting = (markdown: string): string[] => {
  const types: string[] = [];
  visitWithSource(parseMemoAst(markdown), ({ type }) => {
    if (!["text", "paragraph", "softBreak", "hardBreak"].includes(type)) types.push(type);
  });
  return types;
};

const isSameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * Replaces `tag` and the tags under it, or removes them when `replacement` is null. Everything else in the memo stays
 * as written. Returns null when it cannot be done without changing something else, so the memo is left alone.
 */
export function editTag(markdown: string, tag: string, replacement: string | null): string | null {
  const written = findWrittenTags(markdown);
  const rename = (value: string) => (replacement === null ? undefined : replacement + value.slice(tag.length));
  let result = "";
  let cursor = 0;
  for (const { value, from, to } of written) {
    if (!isTagWithin(value, tag)) continue;
    if (from === undefined || to === undefined) return null;
    result += markdown.slice(cursor, from);
    cursor = to;
    const next = rename(value);
    if (next === undefined) {
      const joined = joinAroundRemoved(result, markdown, to);
      result = joined.before;
      cursor += joined.skip;
    } else {
      result += `#${next}`;
    }
  }
  if (cursor === 0) return markdown;
  result += markdown.slice(cursor);

  // Read the result back: the other tags and the formatting must be the same, in the same order. Text on both sides of
  // a removed tag can join into another tag, a list or an image.
  const expected = written.flatMap(({ value }) => (isTagWithin(value, tag) ? (rename(value) ?? []) : value));
  const actual = findWrittenTags(result).map(({ value }) => value);
  return isSameList(expected, actual) && isSameList(listFormatting(markdown), listFormatting(result)) ? result : null;
}
