import { describe, expect, it } from "vitest";
import { editTag, listWrittenTags } from "@/utils/tag-edit";

describe("listWrittenTags", () => {
  it("lists tags as written, once, and none from code, links, HTML or URLs", () => {
    expect(listWrittenTags("#work/project #home #home `#code` [#link](u) https://e.com/#url\n\n```\n#fence\n```")).toEqual([
      "work/project",
      "home",
    ]);
  });
});

describe("editTag: replace", () => {
  // The same cases as the server's RenameTag tests, so both read a memo alike.
  it.each([
    ["#old #o\u200dld #old#old [#old](url) https://example.com/#old #Old", "#new #new #new#new [#old](url) https://example.com/#old #Old"],
    ["<span>#old</span>", "<span>#new</span>"],
    ["<https://example.com/#x> user@example.com #old", "<https://example.com/#x> user@example.com #new"],
    ["#old\n$$\nx\n$$\nnext", "#new\n$$\nx\n$$\nnext"],
    ["==**重点** #old @alice== and ==https://example.com/#old==", "==**重点** #new @alice== and ==https://example.com/#old=="],
    ["[release #old](https://example.com/#old)\n\nOutside #old", "[release #old](https://example.com/#old)\n\nOutside #new"],
    ["See [ https://example.com/#old] and #old", "See [ https://example.com/#old] and #new"],
    ["[text www.example.com/#old #old", "[text www.example.com/#old #new"],
  ])("changes only recognized tags in %j", (before, after) => {
    expect(editTag(before, "old", "new")).toBe(after);
  });

  it.each([
    ["- [ ] buy **#old**\n  - ~~#old~~", "- [ ] buy **#new**\n  - ~~#new~~"],
    ["> quote #old\n> next #old", "> quote #new\n> next #new"],
    ["| a | b |\n|---|---|\n| #old | `#old` |", "| a | b |\n|---|---|\n| #new | `#old` |"],
    ["# Title #old\r\n\r\ntext #old  \r\nmore", "# Title #new\r\n\r\ntext #new  \r\nmore"],
    ["```\n#old\n```\n\n\\#old #old", "```\n#old\n```\n\n\\#old #new"],
    ["a\\_b &amp; #old \\* #old", "a\\_b &amp; #new \\* #new"],
  ])("keeps the rest of the Markdown as written in %j", (before, after) => {
    expect(editTag(before, "old", "new")).toBe(after);
  });

  it("moves the tags under it and leaves tags that only start alike", () => {
    expect(editTag("#work #work/project #workshop", "work", "job")).toBe("#job #job/project #workshop");
    expect(editTag("#work/project", "work/project", "done")).toBe("#done");
  });

  it("returns a memo without the tag unchanged", () => {
    expect(editTag("no tag, `#old`", "old", "new")).toBe("no tag, `#old`");
  });
});

describe("editTag: remove", () => {
  it.each([
    ["Bought a game #old", "Bought a game"],
    ["#old Bought a game", "Bought a game"],
    ["a #old b", "a b"],
    ["a #old, b", "a, b"],
    ["a #old\nb", "a\nb"],
    ["#old #keep", "#keep"],
    ["#keep #old #old/child", "#keep"],
    ["#old #old text", "text"],
    ["- #old item\n- #old", "- item\n- "],
    ["- [ ] #old item", "- [ ] item"],
    ["x #old#keep", "x #keep"],
    ["`#old` #old", "`#old`"],
  ])("removes it with its space from %j", (before, after) => {
    expect(editTag(before, "old", null)).toBe(after);
  });

  it.each(["!#old[alt](https://example.com/x.png) #keep", "#old - not a list", "**#old** text"])(
    "gives up when removing it would change the formatting of %j",
    (content) => {
      expect(editTag(content, "old", null)).toBeNull();
    },
  );

  it("gives up on a tag that is not written as it reads", () => {
    expect(editTag("#a&amp;b", "a&b", "c")).toBeNull();
    expect(editTag("#a&amp;b #old", "old", null)).toBe("#a&amp;b");
  });
});
