import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { instanceServiceClient } from "@/connect";
import { useInstance } from "@/contexts/InstanceContext";
import { instanceKeys } from "@/hooks/useInstanceQueries";
import type { ListInstanceAddonsResponse } from "@/types/proto/api/instance_service_pb";

export const POLLS_ADDON_ID = "polls";
export const REMINDERS_ADDON_ID = "reminders";

export const addonKeys = {
  list: () => [...instanceKeys.all, "addons"] as const,
};

/** The id at the end of an addon's resource name, `instance/addons/{id}`. */
export const addonIdFromName = (name: string): string => name.slice(name.lastIndexOf("/") + 1);

/** Every addon with its saved and running state. Admin only on the server side. */
export function useInstanceAddons() {
  return useQuery({
    queryKey: addonKeys.list(),
    queryFn: () => instanceServiceClient.listInstanceAddons({}),
  });
}

/**
 * Turns an addon on or off. The list shows the server's answer only: nothing changes on screen until the
 * server has saved the change, so a failed save never leaves a switch in a state the server does not hold.
 */
export function useUpdateInstanceAddon() {
  const queryClient = useQueryClient();
  const { refreshProfile } = useInstance();
  return useMutation({
    mutationFn: ({ name, enabled }: { name: string; enabled: boolean }) =>
      instanceServiceClient.updateInstanceAddon({ addon: { name, enabled }, updateMask: { paths: ["enabled"] } }),
    onSuccess: (addon) => {
      queryClient.setQueryData<ListInstanceAddonsResponse>(addonKeys.list(), (previous) =>
        previous ? { ...previous, addons: previous.addons.map((item) => (item.name === addon.name ? addon : item)) } : previous,
      );
      // The profile tells every page which addons serve; the editor and memo views follow it.
      void refreshProfile();
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: addonKeys.list() }),
  });
}

/**
 * Whether an addon serves on this instance, from the profile every visitor loads. A profile kept
 * from an older server (the offline snapshot) has no list: nothing is on.
 */
export function useAddonEnabled(id: string): boolean {
  const { profile } = useInstance();
  return profile.enabledAddons?.includes(id) ?? false;
}
