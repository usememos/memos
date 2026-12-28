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
  /** `offsets[i]` is the original offset of folded code unit `i`; `offsets[folded.length]` is the original length. */
  offsets: number[];
}

const combiningMark = /\p{M}/u;
const isHangulJamo = (code: number) => (code >= 0x1100 && code <= 0x11ff) || (code >= 0xa960 && code <= 0xa97f) || (code >= 0xd7b0 && code <= 0xd7ff);
const isHangulTrailingJamo = (code: number) => (code >= 0x11a8 && code <= 0x11ff) || (code >= 0xd7fb && code <= 0xd7ff);

/** A combining sequence folds as one unit so NFC can compose it (e + U+0301 → é). */
const continuesSequence = (previous: string, codePoint: string): boolean => {
  if (combiningMark.test(codePoint)) return true;
  const code = codePoint.codePointAt(0)!;
  const previousCode = previous.codePointAt(0)!;
  if (isHangulJamo(code) && isHangulJamo(previousCode)) return true;
  return isHangulTrailingJamo(code) && previousCode >= 0xac00 && previousCode <= 0xd7a3 && (previousCode - 0xac00) % 28 === 0;
};

const foldUnit = (unit: string): string => unit.normalize("NFC").toUpperCase().toLowerCase().normalize("NFC");

const foldText = (text: string): FoldedText => {
  const units: { text: string; start: number }[] = [];
  let offset = 0;
  let previous = "";
  for (const codePoint of text) {
    const last = units[units.length - 1];
    if (last && continuesSequence(previous, codePoint)) {
      last.text += codePoint;
    } else {
      units.push({ text: codePoint, start: offset });
    }
    previous = codePoint;
    offset += codePoint.length;
  }
  let folded = "";
  const offsets: number[] = [];
  for (const unit of units) {
    const foldedUnit = foldUnit(unit.text);
    for (let i = 0; i < foldedUnit.length; i++) offsets.push(unit.start);
    folded += foldedUnit;
  }
  offsets.push(text.length);
  return { folded, offsets };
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

  const { folded, offsets } = foldText(text);
  const hits: TextRange[] = [];
  for (const term of preparedTerms) {
    let from = folded.indexOf(term);
    while (from !== -1) {
      // A hit may end partway through a code point that folded to several units (`ß` → `ss`);
      // widen it to that code point's end so the range never splits an original character.
      let endIndex = from + term.length;
      while (endIndex < folded.length && offsets[endIndex] === offsets[endIndex - 1]) endIndex++;
      hits.push({ start: offsets[from], end: offsets[endIndex] });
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
