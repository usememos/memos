import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { describe, expect, it } from "vitest";
import { findTagMetadata, mergeTagCounts, tagBlurSource, tagColorKey, tagRuleLabel, updateTagRule } from "@/lib/tag";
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

  it("does not treat inherited properties as exact metadata", () => {
    const metadata = create(UserSetting_TagMetadataSchema, { backgroundColor: { blue: 1 } });
    const setting = create(UserSetting_TagsSettingSchema, { tags: { ".*": metadata } });

    expect(findTagMetadata("toString", setting)).toBe(metadata);
  });
});
