import { describe, expect, it } from "vitest";
import { formatPoll, parsePoll } from "@/lib/poll";

const id = "0d1f6c2e-8a1b-4c3d-9e8f-1a2b3c4d5e6f";

describe("poll blocks", () => {
  it("reads back what it writes, quotes included", () => {
    const poll = {
      id,
      question: 'Lunch: "where"? # not a comment',
      type: "multiple" as const,
      options: ["Office", "Park: east", "it's 'fine'"],
    };
    const block = formatPoll(poll);
    const body = block.split("\n").slice(1, -1).join("\n");
    expect(parsePoll(body)).toEqual(poll);
  });

  it("reads plain and single-quoted scalars", () => {
    expect(parsePoll(`id: ${id}\nquestion: Where? # comment\noptions:\n- 'A''s'\n- B\n`)).toEqual({
      id,
      question: "Where?",
      type: "single",
      options: ["A's", "B"],
    });
  });

  it("rejects blocks that are not usable polls", () => {
    expect(parsePoll(`id: nope\nquestion: Q\noptions:\n  - A\n  - B`)).toBeUndefined();
    expect(parsePoll(`id: ${id}\nquestion: Q\noptions:\n  - A\n  -  `)).toBeUndefined();
    expect(parsePoll(`id: ${id}\noptions:\n  - A\n  - B`)).toBeUndefined();
    expect(parsePoll("just some code")).toBeUndefined();
  });
});
