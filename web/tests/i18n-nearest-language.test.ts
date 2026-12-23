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
    ["zh-TW", "zh-Hant"],
    ["zh-HK", "zh-Hant"],
    ["zh", "zh-Hans"],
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
