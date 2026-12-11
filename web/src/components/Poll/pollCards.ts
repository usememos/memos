import type { Block, Extension } from "@usememos/editor";
import { POLL_LANGUAGE, type PollDefinition, parsePoll } from "@/lib/poll";

/** The poll a block holds: a `poll` code block whose body is a usable poll. */
export function pollOf(block: Block): PollDefinition | undefined {
  if (block.type !== "code" || block.language.trim().toLowerCase() !== POLL_LANGUAGE) return undefined;
  return parsePoll(block.content.map((span) => span.text).join(""));
}

export interface PollCardMount {
  readonly element: HTMLElement;
  readonly poll: PollDefinition;
}

export interface PollCardsHooks {
  onMount: (mount: PollCardMount) => void;
  onUnmount: (element: HTMLElement) => void;
}

/**
 * Poll blocks drawn as poll cards, like link cards: the editor hands over an element per poll block
 * and keeps it while the block is unchanged, and the host portals a card into it. A block that is
 * not a usable poll stays a code block, so the author sees what to fix.
 */
export const pollCardsExtension = (hooks: PollCardsHooks): Extension => ({
  name: "pollCards",
  blockView: {
    match: (block) => pollOf(block) !== undefined,
    render: (block, element) => {
      const poll = pollOf(block);
      if (!poll) return false;
      hooks.onMount({ element, poll });
      return () => hooks.onUnmount(element);
    },
  },
});
