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

const nfc = (value: string): string => value.normalize("NFC");
const nfd = (value: string): string => value.normalize("NFD");

/**
 * Saved regex source must never be normalized: NFC can rewrite character
 * classes and quantifier operands (`caf[e\u0301]`, `cafe\u0301?`). Instead
 * test the untouched pattern against both spellings of the tag, so a rule
 * saved in either form still covers the canonical tag.
 */
const patternMatchesTag = (rule: string, tag: string): boolean => {
  const pattern = getCompiledPattern(rule);
  return !!pattern && (pattern.test(nfc(tag)) || pattern.test(nfd(tag)));
};

/** Blur-only entries must not mask a matching color. Prefer exact names before legacy patterns. */
export function findTagMetadata(tag: string, { tags }: UserSetting_TagsSetting): UserSetting_TagMetadata | undefined {
  // Tags are NFC; a rule saved decomposed must still match, so compare
  // normalized keys while keeping the saved entries untouched.
  const normalizedTag = nfc(tag);
  const literal = tagColorKey(normalizedTag);
  const entries = Object.entries(tags);
  return (
    entries.find(([rule, metadata]) => metadata.backgroundColor && nfc(rule) === normalizedTag)?.[1] ??
    entries.find(([rule, metadata]) => metadata.backgroundColor && nfc(rule) === literal)?.[1] ??
    entries.find(([rule, metadata]) => metadata.backgroundColor && patternMatchesTag(rule, tag))?.[1]
  );
}

const patternSyntax = /[.*+?^${}()|[\]\\]/g;
const isTagPattern = (rule: string) => rule.search(patternSyntax) !== -1;
const descendantSuffix = "(/.*)?";

/** Color takes the first match. Blur applies if any enabled rule covers the tag. */
export function blurRules(setting: UserSetting_TagsSetting | undefined): string[] {
  // Keep saved rules exactly as written; matchesBlurRule handles spelling.
  return Object.entries(setting?.tags ?? {})
    .filter(([, meta]) => meta.blurContent)
    .map(([rule]) => rule);
}

/** Both settings use the existing anchored pattern format. Only blur includes child tags. */
export function tagColorKey(tag: string): string {
  return nfc(tag).replace(patternSyntax, "\\$&");
}

export function tagBlurKey(tag: string): string {
  const normalized = nfc(tag);
  const literal = tagColorKey(normalized);
  return literal === normalized ? normalized : literal + descendantSuffix;
}

/** Only decode canonical literal keys. Other saved patterns stay editable as written. */
export function tagRuleLabel(key: string): string {
  if (!isTagPattern(key)) return `#${key}`;
  const blur = key.endsWith(descendantSuffix);
  const name = (blur ? key.slice(0, -descendantSuffix.length) : key).replace(/\\(.)/g, "$1");
  return (blur ? tagBlurKey(name) : tagColorKey(name)) === nfc(key) ? `#${nfc(name)}` : key;
}

export function matchesBlurRule(tag: string, rule: string): boolean {
  const normalizedTag = nfc(tag);
  const normalizedRule = nfc(rule);
  if (normalizedTag === normalizedRule) return true;
  return isTagPattern(rule) ? patternMatchesTag(rule, tag) : normalizedTag.startsWith(`${normalizedRule}/`);
}

/** A direct rule can be removed even if another rule also covers this tag. */
export function tagBlurSource(tag: string, tags: UserSetting_TagsSetting["tags"]) {
  const key = tagBlurKey(tag);
  // Return the saved key as written, even if it was saved decomposed.
  const direct = Object.keys(tags).find((rule) => tags[rule].blurContent && nfc(rule) === key);
  if (direct) return direct;
  return Object.keys(tags).find((rule) => tags[rule].blurContent && matchesBlurRule(tag, rule));
}

/**
 * The saved key for a generated rule key: the exact key if present, else a
 * canonically equivalent saved key (e.g. saved decomposed, generated NFC),
 * so updates and duplicate checks resolve to the original entry instead of
 * creating a second one that lookup would shadow.
 */
export function findTagRuleKey(tags: UserSetting_TagsSetting["tags"], key: string): string | undefined {
  if (Object.hasOwn(tags, key)) return key;
  return Object.keys(tags).find((rule) => nfc(rule) === nfc(key));
}

export type TagRulePatch = Partial<Pick<UserSetting_TagMetadata, "backgroundColor" | "blurContent">>;

/** The API replaces the whole map. Preserve unrelated rules and remove empty overrides. */
export function updateTagRule(setting: UserSetting_TagsSetting | undefined, key: string, patch: TagRulePatch) {
  const tags = setting?.tags ?? {};
  const savedKey = findTagRuleKey(tags, key) ?? key;
  const current = Object.hasOwn(tags, savedKey) ? tags[savedKey] : undefined;
  const updated = create(UserSetting_TagMetadataSchema, {
    backgroundColor: current?.backgroundColor,
    blurContent: current?.blurContent,
    ...patch,
  });
  const next = { ...tags, [savedKey]: updated };
  if (!updated.blurContent && !updated.backgroundColor) delete next[savedKey];
  return next;
}
