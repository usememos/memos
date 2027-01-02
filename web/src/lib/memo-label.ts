import type { Memo } from "@/types/proto/api/memo_service_pb";

const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : undefined;

/**
 * A memo named in one line of plain text, at most `maxLength` characters long: its title when it
 * has one, otherwise the start of its text. The snippet is the server's plain-text reading of the
 * content; a memo that is not saved yet has none, so its content stands in.
 */
export const getMemoLabel = (memo: Pick<Memo, "content" | "snippet" | "property">, maxLength: number): string => {
  const text = (memo.property?.title.trim() || memo.snippet || memo.content).replace(/\s+/g, " ").trim();
  if (text.length <= maxLength) return text;

  // Keep the code point limit, but back up if the cut falls inside a grapheme (e.g. a flag).
  const prefix = Array.from(text).slice(0, maxLength).join("");
  if (!segmenter) return prefix.trimEnd();
  for (const { index, segment } of segmenter.segment(text)) {
    if (index + segment.length > prefix.length) return text.slice(0, index).trimEnd();
  }
  return text;
};
