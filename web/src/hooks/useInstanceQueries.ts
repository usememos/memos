import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { instanceServiceClient } from "@/connect";
import { InstanceSetting, InstanceSetting_AccessSetting, InstanceSetting_Key } from "@/types/proto/api/instance_service_pb";

// Query keys factory
export const instanceKeys = {
  all: ["instance"] as const,
  settings: () => [...instanceKeys.all, "settings"] as const,
  setting: (key: InstanceSetting_Key) => [...instanceKeys.settings(), key] as const,
  stats: () => [...instanceKeys.all, "stats"] as const,
};

// Build setting name from key
const buildInstanceSettingName = (key: InstanceSetting_Key): string => {
  const keyName = InstanceSetting_Key[key];
  return `instance/settings/${keyName}`;
};

// Hook to fetch instance resource statistics. Admin only on the server side.
export function useInstanceStats() {
  return useQuery({
    queryKey: instanceKeys.stats(),
    queryFn: () => instanceServiceClient.getInstanceStats({}),
    staleTime: 60_000, // 60s — matches server-side cache TTL
  });
}

// Hook to fetch a specific instance setting
export function useInstanceSetting(key: InstanceSetting_Key) {
  return useQuery({
    queryKey: instanceKeys.setting(key),
    queryFn: async () => {
      const setting = await instanceServiceClient.getInstanceSetting({
        name: buildInstanceSettingName(key),
      });
      return setting;
    },
    staleTime: 1000 * 60 * 5, // 5 minutes
  });
}

// Hook to update instance setting
export function useUpdateInstanceSetting() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (setting: InstanceSetting) => instanceServiceClient.updateInstanceSetting({ instanceSetting: setting }),
    onSuccess: async (setting) => {
      // Update the exact setting cache from the server response so an active
      // setting query does not issue a duplicate request immediately after a
      // successful mutation.
      const keyMatch = setting.name.match(/instance\/settings\/(\w+)/);
      if (keyMatch) {
        const keyName = keyMatch[1] as keyof typeof InstanceSetting_Key;
        const key = InstanceSetting_Key[keyName];
        if (key !== undefined) {
          await queryClient.cancelQueries({ queryKey: instanceKeys.setting(key), exact: true });
          queryClient.setQueryData(instanceKeys.setting(key), setting);
        }
      }
    },
  });
}

// Derived hooks for common settings
export function useAccessSetting() {
  const { data: setting, ...rest } = useInstanceSetting(InstanceSetting_Key.ACCESS);
  const accessSetting: InstanceSetting_AccessSetting | undefined =
    setting?.value.case === "accessSetting" ? setting.value.value : undefined;
  return { data: accessSetting, ...rest };
}
