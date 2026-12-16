import { create } from "@bufbuild/protobuf";
import {
  type UserSetting_TagMetadata,
  UserSetting_TagMetadataSchema,
  type UserSetting_TagsSetting,
} from "@/types/proto/api/user_service_pb";

// Cache compiled regexes to avoid re-compiling on every tag render.
const compiledPatternCache = new Map<string, RegExp | null>();

/** Merge exact tag counts without inheriting Object prototype keys. */
export const mergeTagCounts = (...sources: Array<Record<string, number> | undefined>): Record<string, number> => {
  const result = Object.create(null) as Record<string, number>;
  for (const source of sources) {
    for (const [tag, count] of Object.entries(source ?? {})) result[tag] = (result[tag] ?? 0) + count;
  }
  return result;
};

const getCompiledPattern = (pattern: string): RegExp | null => {
  if (compiledPatternCache.has(pattern)) {
    return compiledPatternCache.get(pattern)!;
  }
  let re: RegExp | null = null;
  try {
    re = new RegExp(`^(?:${pattern})$`);
  } catch {
    // Invalid pattern — cache as null so we skip it without retrying.
  }
  compiledPatternCache.set(pattern, re);
  return re;
};

/**
 * Finds the first matching TagMetadata for a given tag name by treating each
 * key in tagsSetting.tags as an anchored regex pattern (^pattern$).
 *
 * Lookup order:
 * 1. Exact key match (O(1) fast path, backward-compatible).
 * 2. Iterate all keys and test as anchored regex — first match wins.
 */
export const findTagMetadata = (tag: string, tagsSetting: UserSetting_TagsSetting): UserSetting_TagMetadata | undefined => {
  // Fast path: exact match.
  if (Object.hasOwn(tagsSetting.tags, tag)) {
    return tagsSetting.tags[tag];
  }

  // Regex path: treat each key as an anchored pattern.
  for (const [pattern, metadata] of Object.entries(tagsSetting.tags)) {
    const re = getCompiledPattern(pattern);
    if (re?.test(tag)) {
      return metadata;
    }
  }

  return undefined;
};

const isTagPattern = (rule: string) => /[.*+?^${}()|[\]\\]/.test(rule);
const descendantSuffix = "(/.*)?";

/** Color takes the first match. Blur applies if any enabled rule covers the tag. */
export function blurRules(setting: UserSetting_TagsSetting | undefined): string[] {
  return Object.entries(setting?.tags ?? {})
    .filter(([, meta]) => meta.blurContent)
    .map(([rule]) => rule);
}

/** Store literal names like C++ in the existing pattern format, including their descendants. */
export function tagBlurKey(tag: string): string {
  return isTagPattern(tag) ? tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + descendantSuffix : tag;
}

/** Show a literal tag chosen in the UI in place of its escaped storage key. */
export function tagRuleLabel(key: string): string {
  if (!isTagPattern(key)) return `#${key}`;
  if (!key.endsWith(descendantSuffix)) return key;
  const name = key.slice(0, -descendantSuffix.length).replace(/\\(.)/g, "$1");
  return tagBlurKey(name) === key ? `#${name}` : key;
}

export function matchesBlurRule(tag: string, rule: string): boolean {
  if (tag === rule) return true;
  return isTagPattern(rule) ? !!getCompiledPattern(rule)?.test(tag) : tag.startsWith(`${rule}/`);
}

/** A direct rule can be removed even if another rule also covers this tag. */
export function tagBlurSource(tag: string, tags: UserSetting_TagsSetting["tags"]) {
  const key = tagBlurKey(tag);
  if (Object.hasOwn(tags, key) && tags[key].blurContent) return key;
  return Object.keys(tags).find((rule) => tags[rule].blurContent && matchesBlurRule(tag, rule));
}

export type TagRulePatch = Partial<Pick<UserSetting_TagMetadata, "backgroundColor" | "blurContent">>;

/** The API replaces the whole map. Preserve unrelated rules and remove empty overrides. */
export function updateTagRule(setting: UserSetting_TagsSetting | undefined, key: string, patch: TagRulePatch) {
  const tags = setting?.tags ?? {};
  const current = Object.hasOwn(tags, key) ? tags[key] : undefined;
  const updated = create(UserSetting_TagMetadataSchema, {
    backgroundColor: current?.backgroundColor,
    blurContent: current?.blurContent,
    ...patch,
  });
  const next = { ...tags, [key]: updated };
  if (!updated.blurContent && !updated.backgroundColor) delete next[key];
  return next;
}
