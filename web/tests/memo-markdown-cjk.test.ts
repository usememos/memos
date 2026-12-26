import { serializeMarkdown } from "@usememos/editor";
import { describe, expect, it } from "vitest";
import { MEMO_MARKDOWN, MEMO_SYNTAX, parseMemoMarkdown } from "@/lib/memo-ast";

/** The spans of a one-paragraph memo, without block ids. */
const spans = (markdown: string) => {
  const [block] = parseMemoMarkdown(markdown).blocks;
  if (block?.type !== "paragraph") throw new Error(`expected a paragraph, got ${block?.type}`);
  return block.content;
};

/** A memo written back out the way the editor saves it, without the final newline. */
const roundTrip = (markdown: string) =>
  serializeMarkdown(parseMemoMarkdown(markdown), { ...MEMO_MARKDOWN, syntax: MEMO_SYNTAX }).replace(/\n$/, "");

describe("emphasis next to CJK text", () => {
  it("closes bold that ends with punctuation before CJK text", () => {
    expect(spans("**前沿（frontier）**这种")).toEqual([
      { text: "前沿（frontier）", marks: ["bold"] },
      { text: "这种", marks: [] },
    ]);
    expect(spans("这是**前沿（frontier）**模型")).toEqual([
      { text: "这是", marks: [] },
      { text: "前沿（frontier）", marks: ["bold"] },
      { text: "模型", marks: [] },
    ]);
    expect(spans("**前沿。**这种")).toEqual([
      { text: "前沿。", marks: ["bold"] },
      { text: "这种", marks: [] },
    ]);
  });

  it("opens bold that starts with punctuation after CJK text", () => {
    expect(spans("这是**（前沿）**模型")).toEqual([
      { text: "这是", marks: [] },
      { text: "（前沿）", marks: ["bold"] },
      { text: "模型", marks: [] },
    ]);
    expect(spans("これは**（最前線）**です")).toContainEqual({ text: "（最前線）", marks: ["bold"] });
    expect(spans("이것은**（frontier）**모델")).toContainEqual({ text: "（frontier）", marks: ["bold"] });
  });

  it("applies to italic, underscore emphasis, and strikethrough", () => {
    expect(spans("*前沿。*这种")).toContainEqual({ text: "前沿。", marks: ["italic"] });
    expect(spans("_前沿。_这种")).toContainEqual({ text: "前沿。", marks: ["italic"] });
    expect(spans("~~前沿。~~这种")).toContainEqual({ text: "前沿。", marks: ["strike"] });
  });

  it("preserves mixed-script emphasis and intraword underscores", () => {
    expect(spans("**中文**abc")).toContainEqual({ text: "中文", marks: ["bold"] });
    expect(spans("abc**中文**")).toContainEqual({ text: "中文", marks: ["bold"] });
    expect(spans("*中文*abc")).toContainEqual({ text: "中文", marks: ["italic"] });
    expect(spans("abc*中文*")).toContainEqual({ text: "中文", marks: ["italic"] });
    expect(spans("~~中文~~abc")).toContainEqual({ text: "中文", marks: ["strike"] });
    expect(spans("abc~~中文~~")).toContainEqual({ text: "中文", marks: ["strike"] });
    expect(spans("中_文_中")).toEqual([{ text: "中_文_中", marks: [] }]);
  });

  it("preserves mixed-length matches that already worked", () => {
    // The promoted eligibility must not trigger the rule of three.
    expect(spans("**中文*。")).toEqual([
      { text: "*", marks: [] },
      { text: "中文", marks: ["italic"] },
      { text: "。", marks: [] },
    ]);
    expect(spans("。*中文**")).toEqual([
      { text: "。", marks: [] },
      { text: "中文", marks: ["italic"] },
      { text: "*", marks: [] },
    ]);
    expect(spans("*中文**。")).toEqual([
      { text: "中文", marks: ["italic"] },
      { text: "*。", marks: [] },
    ]);
    expect(spans("。**中文*")).toEqual([
      { text: "。*", marks: [] },
      { text: "中文", marks: ["italic"] },
    ]);
    expect(spans("__中文_。")).toContainEqual({ text: "中文", marks: ["italic"] });
    expect(spans("。_中文__")).toContainEqual({ text: "中文", marks: ["italic"] });
    // Strikethrough runs must match in length in the editor, so
    // mixed-length tildes stay literal, as before.
    expect(spans("~~中文~。")).toEqual([{ text: "~~中文~。", marks: [] }]);
    expect(spans("~中文~~。")).toEqual([{ text: "~中文~~。", marks: [] }]);
    expect(spans("这是*（前沿）**模型")).toEqual([{ text: "这是*（前沿）**模型", marks: [] }]);
    expect(spans("这是**（前沿）*模型")).toEqual([{ text: "这是**（前沿）*模型", marks: [] }]);
  });

  it("treats script-shared characters and Bopomofo like the Go parser", () => {
    // Bopomofo (including the extended block) promotes on both sides.
    expect(spans("**ㄅ。**ㄅ")).toEqual([
      { text: "ㄅ。", marks: ["bold"] },
      { text: "ㄅ", marks: [] },
    ]);
    expect(spans("**前沿。**ㆠ")).toContainEqual({ text: "前沿。", marks: ["bold"] });
    expect(spans("**前沿。**ˊ")).toContainEqual({ text: "前沿。", marks: ["bold"] });
    // Characters shared between scripts (Script_Extensions): prolonged
    // sound and iteration marks, including halfwidth forms.
    expect(spans("コーヒー**（温）**です")).toContainEqual({ text: "（温）", marks: ["bold"] });
    expect(spans("ｰ**（温）**です")).toContainEqual({ text: "（温）", marks: ["bold"] });
    expect(spans("かﾞ**（温）**です")).toContainEqual({ text: "（温）", marks: ["bold"] });
    expect(spans("**前沿。**〆")).toContainEqual({ text: "前沿。", marks: ["bold"] });
    expect(spans("**前沿。**〱")).toContainEqual({ text: "前沿。", marks: ["bold"] });
    expect(spans("**前沿。**〼")).toContainEqual({ text: "前沿。", marks: ["bold"] });
    expect(spans("**前沿。**々")).toContainEqual({ text: "前沿。", marks: ["bold"] });
    expect(spans("**前沿。**ｦ")).toContainEqual({ text: "前沿。", marks: ["bold"] });
    expect(spans("**전。**ㄱ")).toContainEqual({ text: "전。", marks: ["bold"] });
    // Non-letters (enclosed forms, ideographic zero) never promote.
    expect(spans("**前沿。**㈠")).toEqual([{ text: "**前沿。**㈠", marks: [] }]);
    expect(spans("**前沿。**〇")).toEqual([{ text: "**前沿。**〇", marks: [] }]);
  });

  it("keeps the CommonMark rules for Latin text and spaces", () => {
    expect(spans("a**（b）**c")).toEqual([{ text: "a**（b）**c", marks: [] }]);
    expect(spans("foo_bar_baz")).toEqual([{ text: "foo_bar_baz", marks: [] }]);
    expect(spans("** 前沿。 **这种")).toEqual([{ text: "** 前沿。 **这种", marks: [] }]);
    expect(spans("`**前沿。**这种`")).toEqual([{ text: "**前沿。**这种", marks: ["code"] }]);
  });

  it("serializes the same marks back out, with no entity encoding", () => {
    // Parse-only assertions would still pass if the serializer dropped or
    // moved a mark, so pin the saved Markdown and its re-parse too.
    const verbatim = [
      "**前沿（frontier）**这种",
      "这是**（前沿）**模型",
      "**前沿。**这种",
      "*前沿。*这种",
      "~~前沿。~~这种",
      "**中文**abc",
      "abc**中文**",
      "中_文_中",
    ];
    for (const markdown of verbatim) {
      expect(roundTrip(markdown)).toBe(markdown);
      expect(spans(roundTrip(markdown))).toEqual(spans(markdown));
    }
    // Underscore italic is written back with asterisks, same marks.
    expect(roundTrip("_前沿。_这种")).toBe("*前沿。*这种");
    expect(spans(roundTrip("_前沿。_这种"))).toEqual(spans("_前沿。_这种"));
    // Literal markers stay literal: the serializer escapes them, and the
    // mixed-length matches keep their original marks after a round trip.
    expect(roundTrip("a**（b）**c")).toBe("a\\*\\*（b）\\*\\*c");
    expect(spans(roundTrip("a**（b）**c"))).toEqual(spans("a**（b）**c"));
    for (const markdown of ["**中文*。", "。*中文**"]) {
      expect(spans(roundTrip(markdown))).toEqual(spans(markdown));
    }
  });
});
