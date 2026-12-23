import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEVICE_PREFERENCES_KEY, getDevicePreferences, updateDevicePreferences } from "@/hooks/useDevicePreferences";

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  refetchSettings: vi.fn(),
  showErrorToast: vi.fn(),
  locale: "en",
}));

vi.mock("@/lib/toast", () => ({ showErrorToast: mocks.showErrorToast }));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    currentUser: { name: "users/alice" },
    userGeneralSetting: {
      locale: mocks.locale,
      memoVisibility: "PRIVATE",
      theme: "system",
      saveMediaMetadata: false,
    },
    refetchSettings: mocks.refetchSettings,
  }),
}));

vi.mock("@/hooks/useUserQueries", () => ({
  useUpdateUserGeneralSetting: () => ({ mutate: mocks.mutate, isPending: false }),
}));

vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  loadLocale: vi.fn(),
  useTranslate: () => (key: string) => key,
}));

vi.mock("@/utils/theme", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/theme")>()),
  loadTheme: vi.fn(),
}));

import PreferencesSection from "@/components/Settings/PreferencesSection";

describe("PreferencesSection", () => {
  beforeEach(() => {
    mocks.mutate.mockReset();
    mocks.showErrorToast.mockReset();
    mocks.locale = "en";
    localStorage.clear();
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, "geolocation");
    Reflect.deleteProperty(window, "isSecureContext");
  });

  it("updates the account setting with the save_media_metadata field mask", () => {
    render(<PreferencesSection />);

    fireEvent.click(screen.getByRole("switch", { name: "setting.preference.save-media-metadata" }));

    expect(mocks.mutate).toHaveBeenCalledOnce();
    expect(mocks.mutate.mock.calls[0][0]).toEqual({
      generalSetting: { saveMediaMetadata: true },
      updateMask: ["save_media_metadata"],
    });
  });

  it("shows the device language when the account has none", () => {
    mocks.locale = "";
    localStorage.setItem("memos-locale", "de");

    render(<PreferencesSection />);

    expect(screen.getByRole("combobox", { name: "common.language" })).toHaveValue("Deutsch");
  });

  it("toggles device preferences in this browser without touching the account setting", () => {
    render(<PreferencesSection />);

    fireEvent.click(screen.getByRole("switch", { name: "memo.link-preview" }));
    fireEvent.click(screen.getByRole("switch", { name: "setting.preference.double-click-edit" }));
    fireEvent.click(screen.getByRole("switch", { name: "setting.preference.edit-in-focus-mode" }));
    fireEvent.click(screen.getByRole("switch", { name: "memo.compact-mode" }));
    fireEvent.click(screen.getByRole("switch", { name: "memo.full-width" }));
    fireEvent.click(screen.getByRole("switch", { name: "memo.include-comments" }));

    expect(JSON.parse(localStorage.getItem(DEVICE_PREFERENCES_KEY) ?? "null")).toEqual({
      linkPreview: false,
      doubleClickEdit: true,
      editInFocusMode: true,
      addLocation: false,
      compactMode: true,
      fullWidth: true,
      includeComments: true,
      // Not toggled here: it stays on, its default.
      keepOnDevice: true,
    });
    expect(mocks.mutate).not.toHaveBeenCalled();

    act(() => updateDevicePreferences({ linkPreview: true }));
    expect(screen.getByRole("switch", { name: "memo.link-preview" })).toBeChecked();
  });

  it.each([
    { reason: "allowed", code: undefined, on: true },
    { reason: "denied", code: 1, on: false },
    { reason: "allowed without a position yet", code: 2, on: true },
  ])("asks for the location when its switch turns on: $reason", ({ code, on }) => {
    const getCurrentPosition = vi.fn((success: () => void, failure: (error: object) => void) =>
      code ? failure({ code, PERMISSION_DENIED: 1 }) : success(),
    );
    Object.defineProperty(navigator, "geolocation", { configurable: true, value: { getCurrentPosition } });
    Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
    render(<PreferencesSection />);

    fireEvent.click(screen.getByRole("switch", { name: "setting.preference.add-location" }));

    expect(getCurrentPosition).toHaveBeenCalledOnce();
    expect(getDevicePreferences().addLocation).toBe(on);
    expect(mocks.showErrorToast.mock.calls).toEqual(on ? [] : [["setting.preference.add-location-denied"]]);
  });

  it("turns the location switch off on a page without HTTPS", () => {
    updateDevicePreferences({ addLocation: true });
    Object.defineProperty(navigator, "geolocation", { configurable: true, value: {} });
    Object.defineProperty(window, "isSecureContext", { configurable: true, value: false });
    render(<PreferencesSection />);

    const locationSwitch = screen.getByRole("switch", { name: "setting.preference.add-location" });
    expect(locationSwitch).toHaveAttribute("aria-disabled", "true");
    expect(locationSwitch).not.toBeChecked();
    expect(screen.getByText("offline.needs-https")).toBeInTheDocument();
  });
});
