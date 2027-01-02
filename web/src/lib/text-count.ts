import { type Block, type Inline, isTextBlock } from "@usememos/editor";
import { parseMemoMarkdown } from "./memo-ast";

const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : undefined;
const wordSegmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "word" }) : undefined;

/** Scripts written without spaces between words, which need a dictionary to be split. */
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;

const countWords = (text: string): number => {
  let words = 0;
  // Words sit between spaces, as in a word processor, so a hyphenated word or a URL is one.
  for (const chunk of text.split(/\s+/)) {
    if (!LETTER_OR_NUMBER.test(chunk)) continue;
    if (!wordSegmenter || !UNSPACED_SCRIPT.test(chunk)) {
      words++;
      continue;
    }
    for (const { isWordLike } of wordSegmenter.segment(chunk)) if (isWordLike) words++;
  }
  return words;
};

/** Characters as a reader sees them: an emoji or an accented letter is one. Line breaks are not counted. */
const countCharacters = (text: string): number => {
  const line = text.replace(/[\r\n]+/g, "");
  if (!graphemes) return Array.from(line).length;
  let characters = 0;
  for (const _ of graphemes.segment(line)) characters++;
  return characters;
};

const LINE_BREAK_TAG = /<br[\s/>]/i;

const readableText = (inline: Inline): string =>
  inline
    .map((span) => {
      if (span.marks.includes("html")) return LINE_BREAK_TAG.test(span.text) ? "\n" : "";
      // The memo shows an escaped `\#` or `\@` as written; the other tokens are formulas and footnote references.
      if (span.image || (span.token && span.token !== "escape")) return "";
      return span.text;
    })
    .join("");

function* blockTexts(block: Block): Generator<string> {
  if (block.type === "table") {
    for (const row of block.rows) for (const cell of row) yield readableText(cell);
    return;
  }
  if (!isTextBlock(block)) return;
  // A raw block is HTML, a formula, a footnote, or Markdown the editor keeps as text; only the last is prose.
  if (block.type === "raw" && block.syntax !== "markdown") return;
  yield readableText(block.content);
}

/** Counts the text a memo shows, without its Markdown syntax, link targets, images, formulas, footnotes or raw HTML. */
export const countMemoText = (markdown: string) => {
  const count = { words: 0, characters: 0 };
  for (const block of parseMemoMarkdown(markdown).blocks) {
    for (const text of blockTexts(block)) {
      count.words += countWords(text);
      count.characters += countCharacters(text);
    }
  }
  return count;
};
