import { create } from "@bufbuild/protobuf";
import { describe, expect, it } from "vitest";
import { getMemoLabel } from "@/lib/memo-label";
import { Memo_PropertySchema, MemoSchema } from "@/types/proto/api/memo_service_pb";

const memo = (init: { content: string; snippet?: string; title?: string }) =>
  create(MemoSchema, {
    name: "memos/label",
    content: init.content,
    snippet: init.snippet ?? "",
    property: init.title === undefined ? undefined : create(Memo_PropertySchema, { title: init.title }),
  });

describe("getMemoLabel", () => {
  it("uses the title of a memo that has one", () => {
    const shoppingList = memo({ content: "# Shopping list\n- [ ] milk", snippet: "Shopping list milk", title: "Shopping list" });

    expect(getMemoLabel(shoppingList, 60)).toBe("Shopping list");
  });

  it("uses the plain-text snippet rather than the Markdown source", () => {
    const tasks = memo({ content: "- [ ] milk\n- [x] **eggs**", snippet: "milk eggs", title: "" });

    expect(getMemoLabel(tasks, 60)).toBe("milk eggs");
  });

  it("falls back to the content of a memo with no snippet, on one line", () => {
    expect(getMemoLabel(memo({ content: "first line\n\n  second line  " }), 60)).toBe("first line second line");
  });

  it("cuts a long text to the given length", () => {
    expect(getMemoLabel(memo({ content: "", snippet: "a".repeat(100) }), 60)).toBe("a".repeat(60));
  });

  it("does not leave a trailing space where the cut falls after a word", () => {
    expect(getMemoLabel(memo({ content: "", snippet: "hello world" }), 6)).toBe("hello");
  });

  it("does not split an emoji at the cut", () => {
    const label = getMemoLabel(memo({ content: "", snippet: `${"a".repeat(59)}\u{1F600}tail` }), 60);

    expect(label).toBe(`${"a".repeat(59)}\u{1F600}`);
  });

  it("keeps a flag in the title only when both code points fit", () => {
    const prefix = "a".repeat(57);
    const entry = memo({ content: "", title: `${prefix} 🇮🇳🇯🇵` });

    expect(getMemoLabel(entry, 59)).toBe(prefix);
    expect(getMemoLabel(entry, 60)).toBe(`${prefix} 🇮🇳`);
  });

  it("is empty for a memo with no text", () => {
    expect(getMemoLabel(memo({ content: "  " }), 60)).toBe("");
  });
});
