import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { userServiceClient } from "@/connect";
import { useAuth } from "@/contexts/AuthContext";
import { userKeys } from "@/hooks/useUserQueries";
import { handleError } from "@/lib/error";
import { buildUserSettingName } from "@/lib/resource-names";
import { type TagRulePatch, updateTagRule } from "@/lib/tag";
import { showErrorToast } from "@/lib/toast";
import { UserSetting_Key } from "@/types/proto/api/user_service_pb";

/** The API replaces all tags. Read the current map inside the lock, never from the render that started the save. */
export function useTagSettings() {
  const { currentUser, userTagsSetting, saveTagSettings, isUserSettingsInitialized } = useAuth();
  const client = useQueryClient();
  const userName = isUserSettingsInitialized ? currentUser?.name : undefined;
  const name = buildUserSettingName(userName ?? "", UserSetting_Key.TAGS);
  const mutationKey = ["tagSettings", name];
  const saving = useIsMutating({ mutationKey }) > 0;
  const { mutateAsync } = useMutation({
    mutationKey,
    // React Query serializes writes across mounts. Web Locks extend that to other tabs when available.
    scope: { id: name },
    mutationFn: async ({ key, patch }: { key: string; patch: TagRulePatch }) => {
      const write = () =>
        saveTagSettings(async () => {
          const current = await userServiceClient.getUserSetting({ name });
          if (current.value.case !== "tagsSetting") throw new Error("Missing tag settings");
          const tags = updateTagRule(current.value.value, key, patch);
          const saved = await userServiceClient.updateUserSetting({
            userSetting: { name, value: { case: "tagsSetting", value: { tags } } },
            updateMask: { paths: ["tags"] },
          });
          if (saved.value.case !== "tagsSetting") throw new Error("Missing saved tag settings");
          return saved.value.value;
        });
      return navigator.locks ? navigator.locks.request(name, write) : write();
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: [...userKeys.all, "settings"] });
    },
  });
  const save = async (key: string, patch: TagRulePatch) => {
    if (!userName || saving) return false;
    try {
      return await mutateAsync({ key, patch });
    } catch (error) {
      handleError(error, showErrorToast, { context: "Save tag settings" });
      return false;
    }
  };
  return { userName, userTagsSetting, save, saving };
}
