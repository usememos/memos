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

/** Blur-only entries must not mask a matching color. Prefer exact names before legacy patterns. */
export function findTagMetadata(tag: string, { tags }: UserSetting_TagsSetting): UserSetting_TagMetadata | undefined {
  // Tags are NFC; a rule saved decomposed must still match, so compare
  // normalized keys while keeping the saved entries untouched.
  const normalizedTag = nfc(tag);
  const literal = tagColorKey(normalizedTag);
  const entries = Object.entries(tags).map(([rule, metadata]) => [nfc(rule), metadata] as const);
  return (
    entries.find(([rule, metadata]) => metadata.backgroundColor && rule === normalizedTag)?.[1] ??
    entries.find(([rule, metadata]) => metadata.backgroundColor && rule === literal)?.[1] ??
    entries.find(([rule, metadata]) => metadata.backgroundColor && getCompiledPattern(rule)?.test(normalizedTag))?.[1]
  );
}

const patternSyntax = /[.*+?^${}()|[\]\\]/g;
const isTagPattern = (rule: string) => rule.search(patternSyntax) !== -1;
const descendantSuffix = "(/.*)?";

/** Color takes the first match. Blur applies if any enabled rule covers the tag. */
export function blurRules(setting: UserSetting_TagsSetting | undefined): string[] {
  return Object.entries(setting?.tags ?? {})
    .filter(([, meta]) => meta.blurContent)
    .map(([rule]) => nfc(rule));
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
  return isTagPattern(normalizedRule)
    ? !!getCompiledPattern(normalizedRule)?.test(normalizedTag)
    : normalizedTag.startsWith(`${normalizedRule}/`);
}

/** A direct rule can be removed even if another rule also covers this tag. */
export function tagBlurSource(tag: string, tags: UserSetting_TagsSetting["tags"]) {
  const key = tagBlurKey(tag);
  // Return the saved key as written, even if it was saved decomposed.
  const direct = Object.keys(tags).find((rule) => tags[rule].blurContent && nfc(rule) === key);
  if (direct) return direct;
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
