import { create } from "@bufbuild/protobuf";
import { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useUpdateUserSetting } from "@/hooks/useUserQueries";
import { handleError } from "@/lib/error";
import { buildUserSettingName } from "@/lib/resource-names";
import { showErrorToast } from "@/lib/toast";
import {
  UserSetting_Key,
  type UserSetting_TagMetadata,
  UserSetting_TagsSettingSchema,
  UserSettingSchema,
} from "@/types/proto/api/user_service_pb";

/** The sidebar and Settings edit the same complete tag map. */
export function useTagSettings() {
  const { currentUser, userTagsSetting, refetchSettings, isUserSettingsInitialized } = useAuth();
  const [saving, setSaving] = useState(false);
  const { mutateAsync } = useUpdateUserSetting();
  const save = async (tags: Record<string, UserSetting_TagMetadata>) => {
    if (!currentUser || !isUserSettingsInitialized || saving) return false;
    setSaving(true);
    try {
      await mutateAsync({
        setting: create(UserSettingSchema, {
          name: buildUserSettingName(currentUser.name, UserSetting_Key.TAGS),
          value: { case: "tagsSetting", value: create(UserSetting_TagsSettingSchema, { tags }) },
        }),
        updateMask: ["tags"],
      });
      await refetchSettings();
      return true;
    } catch (error) {
      handleError(error, showErrorToast, { context: "Save tag settings" });
      return false;
    } finally {
      setSaving(false);
    }
  };
  return { userName: isUserSettingsInitialized ? currentUser?.name : undefined, userTagsSetting, save, saving };
}
