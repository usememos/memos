import type { Memo } from "@/types/proto/api/memo_service_pb";

/**
 * A memo named in one line of plain text, at most `maxLength` characters long: its title when it
 * has one, otherwise the start of its text. The snippet is the server's plain-text reading of the
 * content; a memo that is not saved yet has none, so its content stands in.
 */
export const getMemoLabel = (memo: Pick<Memo, "content" | "snippet" | "property">, maxLength: number): string => {
  const text = (memo.property?.title.trim() || memo.snippet || memo.content).replace(/\s+/g, " ").trim();
  // Counted in code points, so the cut never leaves half of an emoji behind.
  const characters = Array.from(text);
  return characters.length > maxLength ? characters.slice(0, maxLength).join("").trimEnd() : text;
};
