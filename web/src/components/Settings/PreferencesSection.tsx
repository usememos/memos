import { create } from "@bufbuild/protobuf";
import { Select, Switch } from "@usememos/ui";
import { useMemo } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { updateDevicePreferences, useDevicePreferences } from "@/hooks/useDevicePreferences";
import { useUpdateUserGeneralSetting } from "@/hooks/useUserQueries";
import { showErrorToast } from "@/lib/toast";
import { UserSetting_GeneralSetting, UserSetting_GeneralSettingSchema } from "@/types/proto/api/user_service_pb";
import { getLocaleWithFallback, loadLocale, useTranslate } from "@/utils/i18n";
import { convertVisibilityFromString, DEFAULT_VISIBILITY_OPTIONS } from "@/utils/memo";
import { loadTheme } from "@/utils/theme";
import LocaleSelect from "../LocaleSelect";
import ThemeSelect from "../ThemeSelect";
import VisibilityIcon from "../VisibilityIcon";
import SettingGroup from "./SettingGroup";
import { SettingList, SettingListItem } from "./SettingList";
import SettingSection from "./SettingSection";

const PreferencesSection = () => {
  const t = useTranslate();
  const { currentUser, userGeneralSetting: generalSetting, refetchSettings } = useAuth();
  const { mutate: updateUserGeneralSetting, isPending: isUpdatingGeneralSetting } = useUpdateUserGeneralSetting(currentUser?.name);
  const devicePreferences = useDevicePreferences();

  const handleLocaleSelectChange = (locale: Locale) => {
    // Apply locale immediately for instant UI feedback and persist to localStorage
    loadLocale(locale);
    // Persist to user settings
    updateUserGeneralSetting(
      { generalSetting: { locale }, updateMask: ["locale"] },
      {
        onSuccess: () => {
          refetchSettings();
        },
      },
    );
  };

  const visibilityOptions = useMemo(
    () => DEFAULT_VISIBILITY_OPTIONS.map((option) => ({ value: option.name, label: t(option.labelKey) })),
    [t],
  );

  const handleDefaultMemoVisibilityChanged = (value: string) => {
    updateUserGeneralSetting(
      { generalSetting: { memoVisibility: value }, updateMask: ["memo_visibility"] },
      {
        onSuccess: () => {
          refetchSettings();
        },
      },
    );
  };

  const handleThemeChange = (theme: string) => {
    // Apply theme immediately for instant UI feedback
    loadTheme(theme);
    // Persist to user settings
    updateUserGeneralSetting(
      { generalSetting: { theme }, updateMask: ["theme"] },
      {
        onSuccess: () => {
          refetchSettings();
        },
      },
    );
  };

  const handleSaveMediaMetadataChange = (saveMediaMetadata: boolean) => {
    updateUserGeneralSetting(
      { generalSetting: { saveMediaMetadata }, updateMask: ["save_media_metadata"] },
      {
        onSuccess: async () => {
          await refetchSettings();
        },
      },
    );
  };

  const canLocate = window.isSecureContext && "geolocation" in navigator;

  const handleAddLocationChange = (addLocation: boolean) => {
    updateDevicePreferences({ addLocation });
    if (!addLocation) return;
    // Ask for permission here, so the browser does not ask in the middle of writing.
    navigator.geolocation.getCurrentPosition(
      () => {},
      (error) => {
        if (error.code !== error.PERMISSION_DENIED) return;
        updateDevicePreferences({ addLocation: false });
        showErrorToast(t("setting.preference.add-location-denied"));
      },
    );
  };

  // Provide default values if setting is not loaded yet
  const setting: UserSetting_GeneralSetting =
    generalSetting ||
    create(UserSetting_GeneralSettingSchema, {
      memoVisibility: "PRIVATE",
      theme: "system",
      saveMediaMetadata: false,
    });

  return (
    <SettingSection title={t("setting.preference.label")}>
      <SettingGroup title={t("setting.preference.appearance-title")} description={t("setting.preference.appearance-description")}>
        <SettingList>
          <SettingListItem label={t("common.language")} description={t("setting.preference.language-description")}>
            <LocaleSelect value={getLocaleWithFallback(setting.locale)} onChange={handleLocaleSelectChange} />
          </SettingListItem>

          <SettingListItem label={t("setting.preference.theme")} description={t("setting.preference.theme-description")}>
            <ThemeSelect value={setting.theme} onValueChange={handleThemeChange} />
          </SettingListItem>
        </SettingList>
      </SettingGroup>

      <SettingGroup
        title={t("setting.preference.memo-defaults-title")}
        description={t("setting.preference.memo-defaults-description")}
        showSeparator
      >
        <SettingList>
          <SettingListItem
            label={t("setting.preference.default-memo-visibility")}
            description={t("setting.preference.default-memo-visibility-description")}
          >
            <Select.Root
              value={setting.memoVisibility || "PRIVATE"}
              items={visibilityOptions}
              onValueChange={(value) => value !== null && handleDefaultMemoVisibilityChanged(value)}
            >
              <Select.Trigger className="min-w-fit">
                <div className="flex items-center gap-2">
                  <VisibilityIcon visibility={convertVisibilityFromString(setting.memoVisibility)} />
                  <Select.Value />
                </div>
              </Select.Trigger>
              <Select.Popup>
                {visibilityOptions.map((option) => (
                  <Select.Item key={option.value} value={option.value} className="whitespace-nowrap">
                    {option.label}
                  </Select.Item>
                ))}
              </Select.Popup>
            </Select.Root>
          </SettingListItem>
        </SettingList>
      </SettingGroup>

      <SettingGroup
        title={t("setting.preference.uploads-privacy-title")}
        description={t("setting.preference.uploads-privacy-description")}
        showSeparator
      >
        <SettingList>
          <SettingListItem
            label={t("setting.preference.save-media-metadata")}
            description={t("setting.preference.save-media-metadata-description")}
          >
            <Switch
              aria-label={t("setting.preference.save-media-metadata")}
              checked={setting.saveMediaMetadata}
              disabled={isUpdatingGeneralSetting}
              onCheckedChange={handleSaveMediaMetadataChange}
            />
          </SettingListItem>
        </SettingList>
      </SettingGroup>

      <SettingGroup title={t("setting.preference.device-title")} description={t("setting.preference.device-description")} showSeparator>
        <SettingList>
          <SettingListItem label={t("memo.link-preview")} description={t("setting.preference.link-preview-description")}>
            <Switch
              aria-label={t("memo.link-preview")}
              checked={devicePreferences.linkPreview}
              onCheckedChange={(linkPreview) => updateDevicePreferences({ linkPreview })}
            />
          </SettingListItem>

          <SettingListItem
            label={t("setting.preference.double-click-edit")}
            description={t("setting.preference.double-click-edit-description")}
          >
            <Switch
              aria-label={t("setting.preference.double-click-edit")}
              checked={devicePreferences.doubleClickEdit}
              onCheckedChange={(doubleClickEdit) => updateDevicePreferences({ doubleClickEdit })}
            />
          </SettingListItem>

          <SettingListItem
            label={t("setting.preference.edit-in-focus-mode")}
            description={t("setting.preference.edit-in-focus-mode-description")}
          >
            <Switch
              aria-label={t("setting.preference.edit-in-focus-mode")}
              checked={devicePreferences.editInFocusMode}
              onCheckedChange={(editInFocusMode) => updateDevicePreferences({ editInFocusMode })}
            />
          </SettingListItem>

          <SettingListItem
            label={t("setting.preference.add-location")}
            description={canLocate ? t("setting.preference.add-location-description") : t("offline.needs-https")}
          >
            <Switch
              aria-label={t("setting.preference.add-location")}
              checked={canLocate && devicePreferences.addLocation}
              disabled={!canLocate}
              onCheckedChange={handleAddLocationChange}
            />
          </SettingListItem>

          <SettingListItem label={t("memo.compact-mode")} description={t("memo.grid-compact-hint")}>
            <Switch
              aria-label={t("memo.compact-mode")}
              checked={devicePreferences.compactMode}
              onCheckedChange={(compactMode) => updateDevicePreferences({ compactMode })}
            />
          </SettingListItem>

          <SettingListItem label={t("memo.full-width")} description={t("memo.full-width-hint")}>
            <Switch
              aria-label={t("memo.full-width")}
              checked={devicePreferences.fullWidth}
              onCheckedChange={(fullWidth) => updateDevicePreferences({ fullWidth })}
            />
          </SettingListItem>

          <SettingListItem label={t("memo.include-comments")} description={t("memo.include-comments-hint")}>
            <Switch
              aria-label={t("memo.include-comments")}
              checked={devicePreferences.includeComments}
              onCheckedChange={(includeComments) => updateDevicePreferences({ includeComments })}
            />
          </SettingListItem>
        </SettingList>
      </SettingGroup>
    </SettingSection>
  );
};

export default PreferencesSection;
