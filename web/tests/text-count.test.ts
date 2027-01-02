import { describe, expect, it } from "vitest";
import { countMemoText } from "@/lib/text-count";

describe("countMemoText", () => {
  it.each([
    ["nothing", "", 0, 0],
    ["plain text", "Hello world", 2, 11],
    ["a contraction, a hyphenated word and loose punctuation", "don't re-read - this", 3, 20],
    ["formatting without its syntax", "**Bold** and `code`", 3, 13],
    ["a heading and a list", "# Title\n\n- one\n- [ ] two", 3, 11],
    ["a link's text without its target", "[Memos](https://usememos.com)", 1, 5],
    ["no image", "![alt text](https://example.com/a.png)", 0, 0],
    ["table cells", "| a | b |\n| - | - |\n| c | d |", 4, 4],
    ["code blocks", "```js\nlet a\n```", 2, 5],
    ["no raw HTML", "<div>\nhidden\n</div>", 0, 0],
    ["no formula", "the $x^2$ formula", 2, 12],
    ["no footnote reference or note", "Fact[^1]\n\n[^1]: The **source**.", 1, 4],
    ["line breaks as word separators only", "one\ntwo", 2, 6],
    ["an inline <br> as a line break", "one<br>two", 2, 6],
    ["a <br> right after another tag", "<b>one</b><br/>two", 2, 6],
    ["a <br> in a table cell", "| a |\n| - |\n| one<br>two |", 3, 7],
    ["other inline HTML without splitting the word", "H<sub>2</sub>O", 1, 3],
    ["an escaped tag or mention as the memo shows it", "\\#one \\@two", 2, 11],
    ["a lone escaped trigger", "\\#", 0, 2],
    ["an emoji sequence as one character", "👨‍👩‍👧 ok", 1, 4],
  ])("counts %s", (_, markdown, words, characters) => {
    expect(countMemoText(markdown)).toEqual({ words, characters });
  });

  it("splits text written without spaces into words", () => {
    const { words, characters } = countMemoText("今天天气很好");
    expect(words).toBeGreaterThan(1);
    expect(words).toBeLessThan(6);
    expect(characters).toBe(6);
  });
});
