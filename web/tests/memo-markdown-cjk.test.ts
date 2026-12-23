import { describe, expect, it } from "vitest";
import { parseMemoMarkdown } from "@/lib/memo-ast";

/** The spans of a one-paragraph memo, without block ids. */
const spans = (markdown: string) => {
  const [block] = parseMemoMarkdown(markdown).blocks;
  if (block?.type !== "paragraph") throw new Error(`expected a paragraph, got ${block?.type}`);
  return block.content;
};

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

  it("keeps the CommonMark rules for Latin text and spaces", () => {
    expect(spans("a**（b）**c")).toEqual([{ text: "a**（b）**c", marks: [] }]);
    expect(spans("foo_bar_baz")).toEqual([{ text: "foo_bar_baz", marks: [] }]);
    expect(spans("** 前沿。 **这种")).toEqual([{ text: "** 前沿。 **这种", marks: [] }]);
    expect(spans("`**前沿。**这种`")).toEqual([{ text: "**前沿。**这种", marks: ["code"] }]);
  });
});
