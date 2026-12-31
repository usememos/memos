/**
 * Locates search terms inside rendered text the same way the server's `content.contains`
 * filter does: as case-folded substrings. The server folds with Unicode case folding
 * (`cases.Fold`), which JavaScript has no direct equivalent for; upper-casing then
 * lower-casing each code point is the standard approximation and agrees with folding
 * on the cases that matter in practice (`ß` → `ss`, final sigma → `σ`, `İ` → `i̇`).
 *
 * Folding can change a string's length, so matching runs on the folded text and every
 * folded code unit remembers which original offset it came from. The ranges returned
 * are therefore always valid offsets into the original text.
 */

export interface TextRange {
  /** Inclusive start offset in the original text (UTF-16 code units). */
  start: number;
  /** Exclusive end offset in the original text. */
  end: number;
}

interface FoldedText {
  folded: string;
  /** `offsets[i]` is the original offset of folded code unit `i`. */
  offsets: number[];
  /** `ends[i]` is the original end offset of the unit folded code unit `i` came from. */
  ends: number[];
}

const combiningMark = /\p{M}/u;
// Only the modern jamo that NFC actually composes into a syllable.
const isHangulLeadingJamo = (code: number) => code >= 0x1100 && code <= 0x1112;
const isHangulVowelJamo = (code: number) => code >= 0x1161 && code <= 0x1175;
const isHangulTrailingJamo = (code: number) => code >= 0x11a8 && code <= 0x11c2;

/** A combining sequence folds as one unit so NFC can compose it (e + U+0301 → é). */
const continuesSequence = (unit: string, previous: string, codePoint: string): boolean => {
  if (combiningMark.test(codePoint)) return true;
  const code = codePoint.codePointAt(0)!;
  const previousCode = previous.codePointAt(0)!;
  // Only valid composition boundaries join: leading+vowel, vowel+trailing,
  // or a precomposed LV syllable + trailing. Adjacent syllables stay apart.
  if (isHangulVowelJamo(code) && isHangulLeadingJamo(previousCode)) return true;
  if (isHangulTrailingJamo(code) && isHangulVowelJamo(previousCode) && isHangulLeadingJamo(unit.codePointAt(0)!)) return true;
  return isHangulTrailingJamo(code) && previousCode >= 0xac00 && previousCode <= 0xd7a3 && (previousCode - 0xac00) % 28 === 0;
};

const foldCodePoint = (codePoint: string): string => {
  // Uppercasing leaves ẞ unchanged and turns ı into I. Neither round trip gives the default Unicode fold.
  if (codePoint === "ẞ") return "ss";
  if (codePoint === "ı") return codePoint;
  return codePoint.toUpperCase().toLowerCase();
};

const foldUnit = (unit: string): string => {
  const normalized = unit.normalize("NFC");
  // Keep ẞ/ı on their per-code-point fold even when they carry combining marks,
  // so the round trip above cannot turn ı into i or leave ẞ unfolded.
  const folded =
    normalized.includes("ẞ") || normalized.includes("ı")
      ? Array.from(normalized, foldCodePoint).join("")
      : normalized.toUpperCase().toLowerCase();
  return folded.normalize("NFC");
};

const foldText = (text: string): FoldedText => {
  const units: { text: string; start: number; end: number }[] = [];
  let offset = 0;
  let previous = "";
  for (const codePoint of text) {
    const last = units[units.length - 1];
    if (last && continuesSequence(last.text, previous, codePoint)) {
      last.text += codePoint;
      last.end = offset + codePoint.length;
    } else {
      units.push({ text: codePoint, start: offset, end: offset + codePoint.length });
    }
    previous = codePoint;
    offset += codePoint.length;
  }
  let folded = "";
  const offsets: number[] = [];
  const ends: number[] = [];
  for (const unit of units) {
    const foldedUnit = foldUnit(unit.text);
    for (let i = 0; i < foldedUnit.length; i++) {
      offsets.push(unit.start);
      ends.push(unit.end);
    }
    folded += foldedUnit;
  }
  return { folded, offsets, ends };
};

/** Folds and de-duplicates search terms once so they can be matched against many text nodes. */
export const prepareSearchTerms = (terms: readonly string[]): string[] => {
  const prepared = new Set<string>();
  for (const term of terms) {
    const folded = foldText(term.trim()).folded;
    if (folded) prepared.add(folded);
  }
  return Array.from(prepared);
};

/**
 * Every occurrence of any prepared term in `text`, as sorted, non-overlapping ranges.
 * Adjacent or overlapping hits (two terms sharing characters, or a term appearing
 * back-to-back) merge into one range so a highlight never paints the same character twice.
 */
export const findSearchMatches = (text: string, preparedTerms: readonly string[]): TextRange[] => {
  if (!text || preparedTerms.length === 0) return [];

  const { folded, offsets, ends } = foldText(text);
  const hits: TextRange[] = [];
  for (const term of preparedTerms) {
    let from = folded.indexOf(term);
    while (from !== -1) {
      // A hit may end partway through a code point that folded to several units (`ß` → `ss`);
      // widen it to that code point's end so the range never splits an original character.
      hits.push({ start: offsets[from], end: ends[from + term.length - 1] });
      from = folded.indexOf(term, from + 1);
    }
  }
  if (hits.length === 0) return [];

  hits.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: TextRange[] = [];
  for (const hit of hits) {
    const last = merged[merged.length - 1];
    if (last && hit.start <= last.end) {
      last.end = Math.max(last.end, hit.end);
    } else {
      merged.push({ ...hit });
    }
  }
  return merged;
};
