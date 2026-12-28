import { describe, expect, it } from "vitest";
import { findNearestMatchedLanguage } from "@/utils/i18n";

describe("findNearestMatchedLanguage", () => {
  it.each([
    ["fi", "fi"],
    ["en-GB", "en-GB"],
    ["zh-Hant", "zh-Hant"],
  ])("returns %s as it is supported", (language, locale) => {
    expect(findNearestMatchedLanguage(language)).toBe(locale);
  });

  it.each([
    ["pt-pt", "pt-PT"],
    ["en-GB-u-hc-h23", "en-GB"],
    ["pt-PT-u-nu-latn", "pt-PT"],
    ["no-NO-u-hc-h23", "nb"],
  ])("ignores case and locale extensions when matching %s", (language, locale) => {
    expect(findNearestMatchedLanguage(language)).toBe(locale);
  });

  it.each([
    ["zh-TW", "zh-Hant"],
    ["zh-HK", "zh-Hant"],
    ["zh", "zh-Hans"],
    ["no", "nb"],
    ["no-NO", "nb"],
  ])("follows the configured fallback for %s", (language, locale) => {
    expect(findNearestMatchedLanguage(language)).toBe(locale);
  });

  it.each([
    ["fi-FI", "fi"],
    ["ko-KR", "ko"],
    ["en-AU", "en"],
  ])("drops the region from %s", (language, locale) => {
    expect(findNearestMatchedLanguage(language)).toBe(locale);
  });

  it.each([
    ["ka", "ka-GE"],
    ["pt", "pt-BR"],
    ["zh-CN", "zh-Hans"],
  ])("matches %s to a regional translation of the same language", (language, locale) => {
    expect(findNearestMatchedLanguage(language)).toBe(locale);
  });

  it.each([
    ["zh-MO", "zh-Hant"],
    ["zh-Hant-TW", "zh-Hant"],
    ["zh-Hant-HK", "zh-Hant"],
    ["zh-SG", "zh-Hans"],
    ["zh-Hans-CN", "zh-Hans"],
  ])("matches %s to the translation in the same script", (language, locale) => {
    expect(findNearestMatchedLanguage(language)).toBe(locale);
  });

  it.each([["fil"], ["fil-PH"], ["kok"], ["kok-IN"], ["trs"], ["bem"]])(
    "does not match the three-letter language %s to one sharing its first two letters",
    (language) => {
      expect(findNearestMatchedLanguage(language)).toBe("en");
    },
  );

  it("falls back to English for an unknown language", () => {
    expect(findNearestMatchedLanguage("xx")).toBe("en");
  });
});
