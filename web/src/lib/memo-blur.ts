import { matchesBlurRule } from "./tag";

export interface BlurSource {
  name: string;
  tags: readonly string[];
  parent?: string;
}

export type Reveals = ReadonlyMap<string, readonly string[]>;

export interface MemoBlur {
  hidden: boolean;
  toggle?: () => void;
}

export const visible: MemoBlur = { hidden: false };
export const obscured: MemoBlur = { hidden: true };

/** A reveal remembers its ancestors so blurring a thread also clears reveals in replies no longer on screen. */
export function toggleReveal(previous: Reveals, name: string, ancestors: readonly string[]): Reveals {
  const next = new Map(previous);
  if (!next.delete(name)) return next.set(name, ancestors);
  for (const [child, parents] of next) {
    if (parents.includes(name)) next.delete(child);
  }
  return next;
}

interface BlurPolicy {
  rules: readonly string[];
  lookup: (name: string) => BlurSource | null | undefined | "error";
  reveals: Reveals;
  toggle: (name: string, ancestors: string[]) => void;
}

export interface BlurOptions {
  /** On a thread page, the parent controls all its replies until revealed. */
  thread?: string;
  /** Library items are revealed individually, independently of their source memo. */
  item?: string;
}

/** Walk the reply chain, stopping at a revealed ancestor. References never transfer their rules to a memo. */
export function resolveMemoBlur(
  source: BlurSource | string,
  { rules, lookup, reveals, toggle }: BlurPolicy,
  { thread, item }: BlurOptions = {},
): MemoBlur {
  const memo = typeof source === "string" ? lookup(source) : source;
  if (!memo || memo === "error") return obscured;
  const name = item ? `attachment:${item}` : memo.name;
  const ancestors: string[] = [];
  const matches = (record: BlurSource) => record.tags.some((tag) => rules.some((rule) => matchesBlurRule(tag, rule)));
  let affected = matches(memo);
  let parent = memo.parent;
  while (parent) {
    if (parent === memo.name || ancestors.includes(parent)) return obscured;
    ancestors.push(parent);
    const revealed = !item && reveals.get(parent);
    if (revealed) {
      ancestors.push(...revealed);
      break;
    }
    const record = lookup(parent);
    // A reply has its own audience. A confirmed inaccessible parent ends inheritance.
    // While the lookup is pending or failed, keep the preview covered.
    if (record === null) break;
    if (!record || record === "error") return obscured;
    if (matches(record)) {
      if (thread && ancestors.includes(thread)) return obscured;
      affected = true;
    }
    parent = record.parent;
  }
  return affected ? { hidden: !reveals.has(name), toggle: () => toggle(name, ancestors) } : visible;
}
