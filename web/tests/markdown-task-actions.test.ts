import { describe, expect, it } from "vitest";
import { checkAllTasks, uncheckAllTasks } from "@/utils/markdown-task-actions";

describe("checkAllTasks", () => {
  it("checks and unchecks a quoted checklist inside a list item", () => {
    const unchecked = "1. > - [ ] 确认";
    const checked = "1. > - [x] 确认";

    expect(checkAllTasks(unchecked)).toBe(checked);
    expect(uncheckAllTasks(checked)).toBe(unchecked);
  });

  it("checks every unchecked task while preserving source formatting", () => {
    const markdown = ["Intro", "- [ ] first", "* [x] second", "  + [ ] nested", "1. [ ] ordered", "Outro"].join("\n");

    expect(checkAllTasks(markdown)).toBe(["Intro", "- [x] first", "* [x] second", "  + [x] nested", "1. [x] ordered", "Outro"].join("\n"));
  });

  it("returns the original string when no checkbox markers need changing", () => {
    const markdown = ["Intro", "- [x] first", "Outro"].join("\n");

    expect(checkAllTasks(markdown)).toBe(markdown);
  });
});

describe("uncheckAllTasks", () => {
  it("unchecks every checked task while preserving source formatting", () => {
    const markdown = ["Intro", "- [x] first", "* [X] second", "  + [ ] nested", "1. [x] ordered", "Outro"].join("\n");

    expect(uncheckAllTasks(markdown)).toBe(
      ["Intro", "- [ ] first", "* [ ] second", "  + [ ] nested", "1. [ ] ordered", "Outro"].join("\n"),
    );
  });

  it("returns the original string when no checkbox markers need changing", () => {
    const markdown = ["Intro", "- [ ] first", "Outro"].join("\n");

    expect(uncheckAllTasks(markdown)).toBe(markdown);
  });

  it("ignores task-looking text inside fenced and inline code", () => {
    const markdown = ["```", "- [x] not a task", "```", "", "Inline `- [x] not a task` text", "", "- [x] real task"].join("\n");

    expect(uncheckAllTasks(markdown)).toBe(
      ["```", "- [x] not a task", "```", "", "Inline `- [x] not a task` text", "", "- [ ] real task"].join("\n"),
    );
  });

  it("changes the marker of tasks in quotes and of a task that opens a nested list", () => {
    const markdown = ["> - [x] quoted", ">   - [X] nested", "", "- - [x] inner", "", "> ```", "> - [x] code", "> ```"].join("\n");

    expect(uncheckAllTasks(markdown)).toBe(
      ["> - [ ] quoted", ">   - [ ] nested", "", "- - [ ] inner", "", "> ```", "> - [x] code", "> ```"].join("\n"),
    );
  });
});
