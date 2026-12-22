const ARABIC_INDIC_ZERO = 0x0660;
const EXTENDED_ARABIC_INDIC_ZERO = 0x06f0;
const FULLWIDTH_ZERO = 0xff10;

/**
 * Folds Arabic-Indic (U+0660-0669), Persian (U+06F0-06F9) and fullwidth (U+FF10-FF19)
 * digits to ASCII, and the Arabic decimal separator (U+066B) to ".", so values typed on
 * those keyboards reach ASCII-only parsers (`\d`, `Number`, `parseFloat`) intact.
 */
export function normalizeDigits(value: string): string {
  return value.replace(/[\u0660-\u0669\u06f0-\u06f9\uff10-\uff19\u066b]/g, (char) => {
    const code = char.charCodeAt(0);
    if (code === 0x066b) return ".";
    if (code >= FULLWIDTH_ZERO) return String(code - FULLWIDTH_ZERO);
    if (code >= EXTENDED_ARABIC_INDIC_ZERO) return String(code - EXTENDED_ARABIC_INDIC_ZERO);
    return String(code - ARABIC_INDIC_ZERO);
  });
}
