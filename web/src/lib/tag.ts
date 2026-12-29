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

const regexSyntaxChars = ".*+?^${}()|[]\\";
const escapeLiteralChar = (char: string): string => (char && regexSyntaxChars.includes(char) ? `\\${char}` : char);

/**
 * Expand one literal run so each character matches either spelling:
 * `café` (or `cafe\u0301`) becomes `caf(?:é|e\u0301)`. A run followed by a
 * quantifier keeps its final code point untouched, because that code point
 * is the quantifier operand (`cafe\u0301?` makes only the accent optional).
 */
const expandLiteralRun = (run: string, quantified: boolean): string => {
  if (!run) return "";
  const tail = quantified ? [...run].at(-1)! : "";
  const head = quantified ? run.slice(0, run.length - tail.length) : run;
  const expanded = [...nfc(head)]
    .map((char) => {
      const decomposed = nfd(char);
      return decomposed === char
        ? escapeLiteralChar(char)
        : `(?:${escapeLiteralChar(char)}|${[...decomposed].map(escapeLiteralChar).join("")})`;
    })
    .join("");
  return expanded + escapeLiteralChar(tail);
};

/**
 * Rewrite only the literal parts of a saved pattern. The source as a whole
 * must never be normalized: NFC can rewrite character classes and quantifier
 * operands (`caf[e\u0301]`, `cafe\u0301?`), so class contents, escapes and
 * quantified atoms are copied verbatim. Literal runs are expanded to accept
 * either spelling, so a rule saved with mixed NFC/NFD literals
 * (`café/re\u0301sume\u0301.*`) still covers the canonical tag.
 */
const expandPatternLiterals = (pattern: string): string => {
  const chars = [...pattern];
  const hasNamedGroup = /\(\?<(?![=!])[^>]*>/.test(pattern);
  let result = "";
  let run = "";
  let inClass = false;
  const flush = (quantified: boolean) => {
    result += expandLiteralRun(run, quantified);
    run = "";
  };
  // Copy through the next `>` verbatim: capture group names and named
  // backreferences are identifiers, not literals to expand.
  const copyThroughAngle = (start: number): number => {
    let end = start;
    while (end < chars.length && chars[end] !== ">") end++;
    result += chars.slice(start, Math.min(end + 1, chars.length)).join("");
    return Math.min(end, chars.length - 1);
  };
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    if (inClass) {
      result += char;
      if (char === "\\" && i + 1 < chars.length) result += chars[++i];
      else if (char === "]") inClass = false;
      continue;
    }
    if (char === "(" && chars[i + 1] === "?" && chars[i + 2] === "<" && chars[i + 3] !== "=" && chars[i + 3] !== "!") {
      flush(false);
      i = copyThroughAngle(i);
      continue;
    }
    if (char === "\\") {
      const next = chars[i + 1];
      if (hasNamedGroup && next === "k" && chars[i + 2] === "<") {
        flush(false);
        i = copyThroughAngle(i);
        continue;
      }
      const hexLength = next === "u" ? 4 : next === "x" ? 2 : 0;
      const hexDigits = hexLength ? chars.slice(i + 2, i + 2 + hexLength) : [];
      if (hexLength && hexDigits.length === hexLength && hexDigits.every((digit) => /[0-9a-fA-F]/.test(digit))) {
        run += String.fromCharCode(parseInt(hexDigits.join(""), 16));
        i += 1 + hexLength;
      } else if (next !== undefined && !/[0-9A-Za-z]/.test(next)) {
        // Identity escape: the escaped character is a literal.
        run += chars[++i];
      } else {
        flush(false);
        result += char;
        if (next !== undefined) result += chars[++i];
      }
      continue;
    }
    if (char === "[") {
      flush(false);
      inClass = true;
      result += char;
      continue;
    }
    if (char === "*" || char === "+" || char === "?") {
      flush(true);
      result += char;
      continue;
    }
    if (char === "{") {
      let end = i + 1;
      while (end < chars.length && /[0-9,]/.test(chars[end])) end++;
      const quantifier = chars.slice(i, end + 1).join("");
      if (/^\{\d+(,\d*)?\}$/.test(quantifier)) {
        flush(true);
        result += quantifier;
        i = end;
        continue;
      }
      run += char;
      continue;
    }
    if (".^$()|".includes(char)) {
      flush(false);
      result += char;
      continue;
    }
    run += char;
  }
  flush(false);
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
  if (re) {
    try {
      re = new RegExp(`^(?:${expandPatternLiterals(pattern)})$`);
    } catch {
      // A parser gap must not drop a valid saved rule; keep the original.
    }
  }
  compiledPatternCache.set(pattern, re);
  return re;
};

/**
 * Literal parts of the pattern accept either spelling (see
 * expandPatternLiterals); testing both spellings of the tag additionally
 * preserves class and quantifier-operand semantics exactly as saved.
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
