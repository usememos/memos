import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUserLocale } from "@/hooks/useUserLocale";
import i18n from "@/i18n";

const mocks = vi.hoisted(() => ({ locale: "ar" }));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ userGeneralSetting: { locale: mocks.locale } }),
}));

const originalLanguage = i18n.language;
const originalLangAttribute = document.documentElement.getAttribute("lang");
const originalDirAttribute = document.documentElement.getAttribute("dir");

describe("useUserLocale", () => {
  beforeEach(async () => {
    mocks.locale = "ar";
    localStorage.clear();
    localStorage.setItem("memos-locale", "en");
    document.documentElement.lang = "en";
    document.documentElement.dir = "ltr";
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    localStorage.clear();
    if (originalLangAttribute === null) document.documentElement.removeAttribute("lang");
    else document.documentElement.lang = originalLangAttribute;
    if (originalDirAttribute === null) document.documentElement.removeAttribute("dir");
    else document.documentElement.dir = originalDirAttribute;
    await i18n.changeLanguage(originalLanguage);
  });

  it("keeps the user setting direction while its translations load", async () => {
    const { result } = renderHook(() => useUserLocale());

    await waitFor(() => expect(result.current).toBe("rtl"));
    expect(document.documentElement).toHaveAttribute("lang", "ar");
    expect(document.documentElement).toHaveAttribute("dir", "rtl");
  });

  it("keeps the language chosen before sign-up when the account has none", async () => {
    mocks.locale = "";
    localStorage.setItem("memos-locale", "de");

    renderHook(() => useUserLocale());

    await waitFor(() => expect(i18n.language).toBe("de"));
    expect(document.documentElement).toHaveAttribute("lang", "de");
    expect(localStorage.getItem("memos-locale")).toBe("de");
  });
});
