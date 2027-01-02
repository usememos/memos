import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { describe, expect, it } from "vitest";
import {
  findTagMetadata,
  findTagRuleKey,
  matchesBlurRule,
  mergeTagCounts,
  tagBlurSource,
  tagColorKey,
  tagRuleLabel,
  updateTagRule,
} from "@/lib/tag";
import { UserSetting_TagMetadataSchema, UserSetting_TagsSettingSchema, UserStatsSchema } from "@/types/proto/api/user_service_pb";

describe("exact tag keys", () => {
  it("prefers a direct blur rule and otherwise keeps the first inherited match", () => {
    const rule = create(UserSetting_TagMetadataSchema, { blurContent: true });
    const tags = { work: rule, "work/.*": rule };
    expect(tagBlurSource("work/client", tags)).toBe("work");
    expect(tagBlurSource("work/client", { ...tags, "work/client": rule })).toBe("work/client");
  });

  it("keeps a pattern color visible under a blur-only tag", () => {
    const setting = create(UserSetting_TagsSettingSchema, { tags: { "work/.*": { backgroundColor: { blue: 1 } } } });
    setting.tags = updateTagRule(setting, "work/client", { blurContent: true });
    expect(findTagMetadata("work/client", setting)?.backgroundColor?.blue).toBe(1);
  });

  it("colors a literal tag with punctuation without coloring its descendants", () => {
    const key = tagColorKey("C++");
    const setting = create(UserSetting_TagsSettingSchema, { tags: { [key]: { backgroundColor: { blue: 1 } } } });
    expect(tagRuleLabel(key)).toBe("#C++");
    expect(findTagMetadata("C++", setting)?.backgroundColor?.blue).toBe(1);
    expect(findTagMetadata("C++/api", setting)).toBeUndefined();
  });

  it("aggregates names that collide with Object prototype properties", () => {
    const source = Object.fromEntries([
      ["toString", 1],
      ["constructor", 2],
      ["__proto__", 3],
    ]);
    const counts = mergeTagCounts(source, { toString: 4 });

    expect(Object.getPrototypeOf(counts)).toBeNull();
    expect(counts.toString).toBe(5);
    expect(counts.constructor).toBe(2);
    expect(counts.__proto__).toBe(3);
  });

  it("preserves exact prototype-shaped tag keys through protobuf maps", () => {
    const source = Object.fromEntries([
      ["normal", 1],
      ["constructor", 2],
      ["__proto__", 3],
    ]);
    const encoded = toBinary(UserStatsSchema, create(UserStatsSchema, { tagCounts: source }));
    const decoded = fromBinary(UserStatsSchema, encoded);
    const counts = mergeTagCounts(decoded.tagCounts);

    expect(Object.keys(decoded.tagCounts).sort()).toEqual(["__proto__", "constructor", "normal"]);
    expect(counts.normal).toBe(1);
    expect(counts.constructor).toBe(2);
    expect(counts.__proto__).toBe(3);
  });

  it("preserves exact prototype-shaped metadata keys when creating tag settings", () => {
    const source = Object.fromEntries([
      ["normal", { blurContent: false }],
      ["constructor", { blurContent: true }],
      ["__proto__", { blurContent: true }],
    ]);
    const created = create(UserSetting_TagsSettingSchema, { tags: source });
    const decoded = fromBinary(UserSetting_TagsSettingSchema, toBinary(UserSetting_TagsSettingSchema, created));

    expect(Object.keys(created.tags).sort()).toEqual(["__proto__", "constructor", "normal"]);
    expect(Object.keys(decoded.tags).sort()).toEqual(["__proto__", "constructor", "normal"]);
    expect(decoded.tags.normal.blurContent).toBe(false);
    expect(decoded.tags["constructor"].blurContent).toBe(true);
    expect(decoded.tags.__proto__.blurContent).toBe(true);
  });

  it("preserves saved regex semantics for color rules", () => {
    const blue = create(UserSetting_TagMetadataSchema, { backgroundColor: { blue: 1 } });
    for (const rule of ["caf[e\u0301]", "cafe\u0301?"]) {
      const setting = create(UserSetting_TagsSettingSchema, { tags: { [rule]: blue } });
      expect(findTagMetadata("cafe", setting)).toBe(blue);
    }
    const setting = create(UserSetting_TagsSettingSchema, { tags: { "cafe\u0301?": blue } });
    expect(findTagMetadata("caf\u00e9", setting)).toBe(blue);
  });

  it("keeps saved regex rules with mixed NFC/NFD literals matching", () => {
    const blue = create(UserSetting_TagMetadataSchema, { backgroundColor: { blue: 1 } });
    const setting = create(UserSetting_TagsSettingSchema, {
      tags: { "caf\u00e9/re\u0301sume\u0301.*": blue },
    });
    expect(findTagMetadata("caf\u00e9/r\u00e9sum\u00e9", setting)).toBe(blue);
    expect(findTagMetadata("caf\u00e9/r\u00e9sum\u00e9/client", setting)).toBe(blue);
    expect(findTagMetadata("cafe/resume", setting)).toBeUndefined();
  });

  it("keeps hex escapes from merging into a preceding backreference", () => {
    const blue = create(UserSetting_TagMetadataSchema, { backgroundColor: { blue: 1 } });
    for (const rule of ["([a-z])\\1\\x30", "([a-z])\\1\\u0030"]) {
      const setting = create(UserSetting_TagsSettingSchema, { tags: { [rule]: blue } });
      expect(findTagMetadata("aa0", setting)).toBe(blue);
      expect(findTagMetadata("aa", setting)).toBeUndefined();
      expect(matchesBlurRule("aa0", rule)).toBe(true);
      expect(matchesBlurRule("ab0", rule)).toBe(false);
    }
  });

  it("keeps quantified mixed-spelling rules matching without rewriting them", () => {
    const blue = create(UserSetting_TagMetadataSchema, { backgroundColor: { blue: 1 } });
    const rule = "(caf\u00e9/re\u0301sume\u0301)+";
    const setting = create(UserSetting_TagsSettingSchema, { tags: { [rule]: blue } });
    expect(findTagMetadata("caf\u00e9/r\u00e9sum\u00e9caf\u00e9/r\u00e9sum\u00e9", setting)).toBe(blue);
    expect(matchesBlurRule("caf\u00e9/r\u00e9sum\u00e9", rule)).toBe(true);
    expect(findTagMetadata(`${"caf\u00e9/".repeat(20)}x`, setting)).toBeUndefined();
  });

  it("matches partially composed literals against the canonical tag", () => {
    const blue = create(UserSetting_TagMetadataSchema, { backgroundColor: { blue: 1 } });
    const setting = create(UserSetting_TagsSettingSchema, { tags: { "\u00ea\u0301": blue } });
    expect(findTagMetadata("\u1ebf", setting)).toBe(blue);
  });

  it("resolves updates to a canonically equivalent saved key", () => {
    const setting = create(UserSetting_TagsSettingSchema, {
      tags: { "cafe\u0301": { backgroundColor: { blue: 1 } } },
    });
    expect(findTagRuleKey(setting.tags, tagColorKey("caf\u00e9"))).toBe("cafe\u0301");
    setting.tags = updateTagRule(setting, tagColorKey("caf\u00e9"), { blurContent: true });
    expect(Object.keys(setting.tags)).toEqual(["cafe\u0301"]);
    expect(setting.tags["cafe\u0301"].blurContent).toBe(true);
    expect(findTagMetadata("caf\u00e9", setting)?.backgroundColor?.blue).toBe(1);
  });

  it("does not treat inherited properties as exact metadata", () => {
    const metadata = create(UserSetting_TagMetadataSchema, { backgroundColor: { blue: 1 } });
    const setting = create(UserSetting_TagsSettingSchema, { tags: { ".*": metadata } });

    expect(findTagMetadata("toString", setting)).toBe(metadata);
  });
});
