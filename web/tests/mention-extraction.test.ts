import { describe, expect, it } from "vitest";
import { extractMemoTags, extractMentionUsernames } from "@/lib/memo-ast";

describe("extractMentionUsernames", () => {
  it("uses the same Markdown contexts and exact spelling as rendering", () => {
    expect(
      extractMentionUsernames("**@Alice** ~~@bob~~ `@code` [@link](/x) ![@image](/x) https://example.com/@url $@math$ @Alice"),
    ).toEqual(["Alice", "bob"]);
  });

  it("keeps escapes and GFM emails opaque", () => {
    expect(extractMentionUsernames("\\@escaped @alice@example.com @ok")).toEqual(["ok"]);
  });

  it("keeps case-distinct username references distinct", () => {
    expect(extractMentionUsernames("@Alice @alice @Alice")).toEqual(["Alice", "alice"]);
  });

  it.each([
    ["a quote in a quote", "> > ask @bob #work/home"],
    ["a heading in a list", "- # @bob #work/home"],
    ["a quote in a list", "- > @bob #work/home"],
    ["a list item's second paragraph", "- a\n\n  @bob #work/home"],
    ["a footnote", "text[^1]\n\n[^1]: @bob #work/home"],
    ["a footnote's second paragraph", "[^1]: a\n\n    @bob #work/home"],
    ["a quoted footnote", "> [^1]: @bob #work/home"],
    ["a collapsible section", "<details>\n\n@bob #work/home\n\n</details>"],
  ])("reads %s", (_, markdown) => {
    expect(extractMentionUsernames(markdown)).toEqual(["bob"]);
    expect(extractMemoTags(markdown)).toEqual(["work", "work/home"]);
  });

  it("reads a mention whose @ is written as an entity", () => {
    for (const markdown of ["&#64;bob", "&commat;bob", "> > &#64;bob", "| a |\n| - |\n| &#64;bob |"]) {
      expect(extractMentionUsernames(markdown)).toEqual(["bob"]);
    }
  });

  it.each([
    ["paragraphs", "@a\n\n**bob**", ["a"]],
    ["paragraphs after an entity", "&#64;\n\nbob", []],
    ["table cells", "| @a | **b** | &#64; | bob |\n| - | - | - | - |", ["a"]],
    ["formats", "@a*b* &#64;**bob**", ["a"]],
    ["a memo and its footnote", "@a\n\n[^1]: **b**\n\n**c**", ["a"]],
  ])("does not join the text of %s", (_, markdown, usernames) => {
    expect(extractMentionUsernames(markdown)).toEqual(usernames);
  });

  it("keeps literal text opaque in nested blocks", () => {
    const literal = "`@code #code` [@link #link](/x) \\@escaped \\#escaped $@math #math$";
    for (const markdown of [
      `> > ${literal}`,
      `- a\n\n  ${literal}`,
      `[^1]: ${literal}`,
      "- a\n\n  ```\n  @block #block\n  ```",
      "<div>@html #html</div>",
    ]) {
      expect(extractMentionUsernames(markdown)).toEqual([]);
      expect(extractMemoTags(markdown)).toEqual([]);
    }
  });
});
