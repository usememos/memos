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

const nfc = (value: string): string => value.normalize("NFC");
const nfd = (value: string): string => value.normalize("NFD");

/**
 * A saved pattern is matched exactly as written: rewriting its literals
 * would change escape, class, quantifier and backreference semantics
 * (`([a-z])\1\x30`, `caf[e\u0301]`, `cafe\u0301?`) and could introduce
 * overlapping alternatives under quantifiers. Instead the tag is tested in
 * both spellings, which covers rules saved uniformly composed or decomposed.
 */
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
 * Whether the pattern mixes composed and decomposed literals
 * (`caf\u00e9/re\u0301sume\u0301.*`), which neither spelling of the tag
 * matches whole. Hex escapes are decoded for detection only; the pattern
 * itself is never rewritten.
 */
const mixesSpellings = (pattern: string): boolean => {
  const sample = pattern.replace(/\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(.))/gs, (_match, unicode, hex, escaped) =>
    unicode || hex ? String.fromCharCode(parseInt(unicode ?? hex, 16)) : escaped,
  );
  const composed = [...sample].some((char) => nfd(char) !== char);
  return composed && sample !== nfc(sample);
};

/**
 * Every spelling of the tag with each grapheme independently composed,
 * partially composed, or decomposed (`\u1ebf`, `\u00ea\u0301`,
 * `e\u0302\u0301`), so a mixed-spelling rule matches the canonical tag.
 * Returns null past a variant cap, leaving the two whole spellings.
 */
const spellingVariants = (tag: string): string[] | null => {
  let variants = [""];
  for (const char of nfc(tag)) {
    const decomposed = nfd(char);
    const options = [char];
    if (decomposed !== char) {
      const parts = [...decomposed];
      for (let i = 1; i < parts.length; i++) {
        const partial = nfc(parts.slice(0, i + 1).join("")) + parts.slice(i + 1).join("");
        if (!options.includes(partial)) options.push(partial);
      }
      if (!options.includes(decomposed)) options.push(decomposed);
    }
    variants = variants.flatMap((variant) => options.map((option) => variant + option));
    if (variants.length > 1024) return null;
  }
  return variants;
};

const patternMatchCache = new Map<string, boolean>();

const patternMatchesTag = (rule: string, tag: string): boolean => {
  const key = `${rule}\0${tag}`;
  const cached = patternMatchCache.get(key);
  if (cached !== undefined) return cached;
  const pattern = getCompiledPattern(rule);
  let matches = !!pattern && (pattern.test(nfc(tag)) || pattern.test(nfd(tag)));
  if (!matches && pattern && mixesSpellings(rule)) {
    matches = spellingVariants(tag)?.some((variant) => pattern.test(variant)) ?? false;
  }
  if (patternMatchCache.size > 1000) patternMatchCache.clear();
  patternMatchCache.set(key, matches);
  return matches;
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
const patternSyntaxChars = ".*+?^${}()|[]\\";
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

/**
 * Decode a generated literal blur key: pattern syntax escaped, plus the
 * descendant suffix when the tag needed escaping. A key saved before tag
 * normalization can mix NFC and NFD spellings (`café-re\u0301sume\u0301\+\+`),
 * which neither spelling of the tag matches as a regex, so compare the
 * decoded name canonically. Anything with unescaped pattern syntax is an
 * arbitrary regex and stays untouched.
 */
const generatedBlurLiteral = (rule: string): { name: string; descendants: boolean } | undefined => {
  const descendants = rule.endsWith(descendantSuffix);
  const body = descendants ? rule.slice(0, -descendantSuffix.length) : rule;
  let name = "";
  let escaped = false;
  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    if (char === "\\") {
      const next = body[i + 1];
      if (!next || !patternSyntaxChars.includes(next)) return undefined;
      name += next;
      escaped = true;
      i++;
    } else if (patternSyntaxChars.includes(char)) {
      return undefined;
    } else {
      name += char;
    }
  }
  return name && (escaped || descendants) ? { name, descendants } : undefined;
};

export function matchesBlurRule(tag: string, rule: string): boolean {
  const normalizedTag = nfc(tag);
  const normalizedRule = nfc(rule);
  if (normalizedTag === normalizedRule) return true;
  const generated = generatedBlurLiteral(rule);
  if (generated) {
    const name = nfc(generated.name);
    return normalizedTag === name || (generated.descendants && normalizedTag.startsWith(`${name}/`));
  }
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
