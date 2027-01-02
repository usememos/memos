import { useSyncExternalStore } from "react";
import {
  DEFAULT_DEVICE_PREFERENCES,
  type DevicePreferences,
  getDevicePreferences,
  subscribeDevicePreferences,
} from "@/lib/device-preferences";

// The store itself has no React in it and lives in `lib`, where code outside components reads it.
export {
  carryOverTimelineChoices,
  DEVICE_PREFERENCES_KEY,
  type DevicePreferences,
  getDevicePreferences,
  setSpaceHiddenFromHome,
  updateDevicePreferences,
} from "@/lib/device-preferences";

export function useDevicePreferences(): DevicePreferences {
  return useSyncExternalStore(subscribeDevicePreferences, getDevicePreferences, () => DEFAULT_DEVICE_PREFERENCES);
}
