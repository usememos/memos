/**
 * Polls live in a memo's Markdown as a fenced code block with the language `poll`, so a memo keeps
 * reading well anywhere Markdown is shown. The block holds a small YAML document:
 *
 * ```poll
 * id: 0d1f6c2e-8a1b-4c3d-9e8f-1a2b3c4d5e6f
 * question: "Where should we eat?"
 * type: single
 * options:
 *   - "Office"
 *   - "Park"
 * ```
 *
 * The server reads the same block with a full YAML parser and is the authority on votes; this
 * reader covers the shape this app writes (plain or quoted scalars and a list of options).
 */

export const POLL_LANGUAGE = "poll";
export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 64;
const POLL_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type PollType = "single" | "multiple";

export interface PollDefinition {
  id: string;
  question: string;
  type: PollType;
  options: string[];
}

const unquote = (raw: string): string => {
  const value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  // A plain scalar ends at a comment.
  const comment = value.search(/\s#/);
  return (comment >= 0 ? value.slice(0, comment) : value).trim();
};

/** Reads a poll block's body; undefined when it is not a usable poll. */
export function parsePoll(source: string): PollDefinition | undefined {
  const fields: Record<string, string> = {};
  const options: string[] = [];
  let inOptions = false;
  for (const line of source.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const item = line.match(/^\s+-\s+(.*)$/) ?? line.match(/^-\s+(.*)$/);
    if (item && inOptions) {
      options.push(unquote(item[1]));
      continue;
    }
    const field = line.match(/^([a-z]+):\s*(.*)$/);
    if (!field) return undefined;
    inOptions = field[1] === "options";
    if (!inOptions) fields[field[1]] = unquote(field[2]);
  }
  const id = fields.id ?? "";
  const question = (fields.question ?? "").trim();
  const trimmed = options.map((option) => option.trim()).filter(Boolean);
  if (!POLL_ID_PATTERN.test(id) || !question || trimmed.length < POLL_MIN_OPTIONS || trimmed.length > POLL_MAX_OPTIONS) {
    return undefined;
  }
  return { id, question, type: fields.type === "multiple" ? "multiple" : "single", options: trimmed };
}

/** Writes a poll block, quoting every value so any text the author typed reads back unchanged. */
export function formatPoll(poll: PollDefinition): string {
  const lines = [
    "```" + POLL_LANGUAGE,
    `id: ${poll.id}`,
    `question: ${JSON.stringify(poll.question.trim())}`,
    `type: ${poll.type}`,
    "options:",
    ...poll.options.map((option) => `  - ${JSON.stringify(option.trim())}`),
    "```",
  ];
  return lines.join("\n");
}

/** A poll's resource name: `memos/{memo}/polls/{id}`. */
export const pollResourceName = (memoName: string, pollId: string) => `${memoName}/polls/${pollId}`;
