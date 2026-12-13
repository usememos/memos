import { describe, expect, test } from "vitest";
import { validationService } from "@/components/MemoEditor/edit/services/validationService";
import { createInitialState } from "@/components/MemoEditor/edit/state";

const stateWithContent = (content: string) => {
  const state = createInitialState();
  state.content = content;
  return state;
};

describe("editor content validation", () => {
  test.each(["", "   ", "\t\n "])("blocks saving blank content %j", (content) => {
    expect(validationService.canSave(stateWithContent(content))).toEqual({
      valid: false,
      reason: "editor.validation.content-required",
    });
  });

  // @usememos/editor serializes leading/trailing whitespace as numeric entities, so a
  // whitespace-only memo reaches canSave as e.g. "&#32; &#32;\n" instead of spaces.
  test.each([
    "&#32;\n",
    "&#32;&#32;\n",
    "&#32; &#32;\n",
    "&#32;  &#32;\n",
    "&#9;\n",
    "&#32;\t&#32;\n",
    "&#32;\\\n&#32;\n", // Space, Shift+Enter, Space
    "&#32;\n\n&#32;\n",
    "&#x20;",
    "&Tab;",
    "&NewLine;",
    "&MediumSpace;",
    "&ThickSpace;",
    "&nbsp;",
    "&NonBreakingSpace;",
    "&ThinSpace;",
  ])("blocks saving entity-escaped whitespace content %j", (content) => {
    expect(validationService.canSave(stateWithContent(content))).toEqual({
      valid: false,
      reason: "editor.validation.content-required",
    });
  });

  test.each(["\\&#32;", "&#32;\\\nhello", "&#32;\n\n---", "&#32;![](image.png)", "    &Tab;"])(
    "preserves visible Markdown in %j",
    (content) => {
      expect(validationService.canSave(stateWithContent(content))).toEqual({ valid: true });
    },
  );

  // "&NBSP;" is not a valid named reference (they are case-sensitive), so it
  // stays literal text and counts as visible content.
  test.each(["memo", "&#32; hello", "a &#32; b", "&#124;", "&#33;&#33;", "&amp;", "&#9999999;", "&notarealentity;", "&NBSP;"])(
    "allows saving visible content %j",
    (content) => {
      expect(validationService.canSave(stateWithContent(content))).toEqual({ valid: true });
    },
  );
});
