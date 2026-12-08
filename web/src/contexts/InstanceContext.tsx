import { create } from "@bufbuild/protobuf";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { instanceServiceClient } from "@/connect";
import { useAccessSetting, useUpdateInstanceSetting } from "@/hooks/useInstanceQueries";
import { getDevicePreferences, subscribeDevicePreferences } from "@/lib/device-preferences";
import { isTransportFailure } from "@/lib/offline/reachability";
import { loadSnapshot, saveSnapshot } from "@/lib/offline/reading-copy";
import {
  InstanceProfile,
  InstanceProfile_AIFeaturesSchema,
  InstanceProfileSchema,
  InstanceSetting,
  InstanceSetting_AccessSetting,
  InstanceSetting_AccessSettingSchema,
  InstanceSetting_AISetting,
  InstanceSetting_AISettingSchema,
  InstanceSetting_GeneralSetting,
  InstanceSetting_GeneralSettingSchema,
  InstanceSetting_Key,
  InstanceSetting_NotificationSetting,
  InstanceSetting_NotificationSettingSchema,
  InstanceSetting_StorageSetting,
  InstanceSetting_StorageSettingSchema,
} from "@/types/proto/api/instance_service_pb";
import { setManagedAttachmentInstanceUrl } from "@/utils/managed-attachment";

const instanceSettingNamePrefix = "instance/settings/";

const buildInstanceSettingName = (key: InstanceSetting_Key): string => {
  const keyName = InstanceSetting_Key[key];
  return `${instanceSettingNamePrefix}${keyName}`;
};

interface InstanceState {
  profile: InstanceProfile;
  settings: InstanceSetting[];
  /** Instance profile has settled, while non-routing settings may still be loading. */
  isProfileInitialized: boolean;
  isInitialized: boolean;
  isLoading: boolean;
  // True only when the profile was successfully fetched from the server.
  // Remains false if initialization failed, so consumers can distinguish
  // "no admin exists" from "failed to load profile".
  profileLoaded: boolean;
}

interface InstanceContextValue extends InstanceState {
  accessSetting: InstanceSetting_AccessSetting;
  generalSetting: InstanceSetting_GeneralSetting;
  storageSetting: InstanceSetting_StorageSetting;
  notificationSetting: InstanceSetting_NotificationSetting;
  aiSetting: InstanceSetting_AISetting;
  initialize: () => Promise<void>;
  /** Loads the profile again, for a caller whose identity changed. */
  refreshProfile: () => Promise<void>;
  fetchSetting: (key: InstanceSetting_Key) => Promise<void>;
  fetchSettings: (keys: InstanceSetting_Key[]) => Promise<void>;
  updateSetting: (setting: InstanceSetting) => Promise<void>;
}

/** What is kept of the instance for a start with no server. */
interface InstanceSnapshot {
  profile: InstanceProfile;
  settings: InstanceSetting[];
}

const InstanceContext = createContext<InstanceContextValue | null>(null);

export function InstanceProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<InstanceState>({
    profile: create(InstanceProfileSchema, {}),
    settings: [],
    isProfileInitialized: false,
    isInitialized: false,
    isLoading: true,
    profileLoaded: false,
  });

  const fetchedSettingsRef = useRef<Set<string>>(new Set());
  // The instance as the server last gave it, for the reading copy. Turning "Offline reading"
  // on in the middle of a session keeps it from that moment, not from the next start.
  const instanceRef = useRef<InstanceSnapshot | undefined>(undefined);
  useEffect(() => {
    let kept = getDevicePreferences().keepOnDevice;
    const stop = subscribeDevicePreferences(() => {
      const keep = getDevicePreferences().keepOnDevice;
      if (keep && !kept && instanceRef.current) void saveSnapshot("instance", "", instanceRef.current);
      kept = keep;
    });
    return () => {
      stop();
    };
  }, []);
  const { data: queriedAccessSetting } = useAccessSetting();
  const { mutateAsync: updateAccessSetting } = useUpdateInstanceSetting();

  // Memoize derived settings to prevent unnecessary recalculations
  const accessSetting = useMemo((): InstanceSetting_AccessSetting => {
    if (queriedAccessSetting) {
      return queriedAccessSetting;
    }
    return create(InstanceSetting_AccessSettingSchema, { accessMode: state.profile.accessMode });
  }, [queriedAccessSetting, state.profile.accessMode]);

  const generalSetting = useMemo((): InstanceSetting_GeneralSetting => {
    const setting = state.settings.find((s) => s.name === `${instanceSettingNamePrefix}GENERAL`);
    if (setting?.value.case === "generalSetting") {
      return setting.value.value;
    }
    return create(InstanceSetting_GeneralSettingSchema, {});
  }, [state.settings]);

  const storageSetting = useMemo((): InstanceSetting_StorageSetting => {
    const setting = state.settings.find((s) => s.name === `${instanceSettingNamePrefix}STORAGE`);
    if (setting?.value.case === "storageSetting") {
      return setting.value.value;
    }
    return create(InstanceSetting_StorageSettingSchema, {});
  }, [state.settings]);

  const notificationSetting = useMemo((): InstanceSetting_NotificationSetting => {
    const setting = state.settings.find((s) => s.name === `${instanceSettingNamePrefix}NOTIFICATION`);
    if (setting?.value.case === "notificationSetting") {
      return setting.value.value;
    }
    return create(InstanceSetting_NotificationSettingSchema, {});
  }, [state.settings]);

  const aiSetting = useMemo((): InstanceSetting_AISetting => {
    const setting = state.settings.find((s) => s.name === `${instanceSettingNamePrefix}AI`);
    if (setting?.value.case === "aiSetting") {
      return setting.value.value;
    }
    return create(InstanceSetting_AISettingSchema, {});
  }, [state.settings]);

  // The profile differs by caller: the admin and the AI features are only sent to a signed-in
  // user, so it is loaded again when the identity changes.
  const loadProfile = useCallback(
    () =>
      instanceServiceClient
        .getInstanceProfile({})
        .then((profile) => {
          // Managed attachment URLs are resolved against the instance URL, and the
          // parser runs outside React (card layout estimation), so it reads the
          // value from module scope rather than from this context.
          setManagedAttachmentInstanceUrl(profile.instanceUrl);
          setState((prev) => ({
            ...prev,
            profile,
            isProfileInitialized: true,
            profileLoaded: true,
          }));
          return profile;
        })
        .catch(async (error) => {
          console.error("Failed to initialize instance profile:", error);
          // With no answer from the server, use what was kept at the last start. It counts
          // as loaded: an instance that had an admin then still has one.
          const snapshot = isTransportFailure(error) ? await loadSnapshot<InstanceSnapshot>("instance") : undefined;
          if (snapshot) {
            setManagedAttachmentInstanceUrl(snapshot.value.profile.instanceUrl);
            setState((prev) => ({
              ...prev,
              profile: snapshot.value.profile,
              settings: prev.settings.length > 0 ? prev.settings : snapshot.value.settings,
              isProfileInitialized: true,
              profileLoaded: true,
            }));
            return undefined;
          }
          setState((prev) => ({ ...prev, isProfileInitialized: true }));
          return undefined;
        }),
    [],
  );

  const refreshProfile = useCallback(async () => {
    await loadProfile();
  }, [loadProfile]);

  const initialize = useCallback(async () => {
    setState((prev) => ({ ...prev, isLoading: true }));

    const profileRequest = loadProfile();

    const settingsRequest = instanceServiceClient
      .batchGetInstanceSettings({
        names: [buildInstanceSettingName(InstanceSetting_Key.GENERAL)],
      })
      .then((settingsResponse) => {
        for (const setting of settingsResponse.instanceSettings) {
          fetchedSettingsRef.current.add(setting.name);
        }
        setState((prev) => ({ ...prev, settings: settingsResponse.instanceSettings }));
        return settingsResponse.instanceSettings;
      })
      .catch(async (error) => {
        console.error("Failed to initialize instance settings:", error);
        // The settings alone got no answer: use the ones kept at the last start, so the
        // instance's own title and policies do not fall back to the defaults.
        const snapshot = isTransportFailure(error) ? await loadSnapshot<InstanceSnapshot>("instance") : undefined;
        if (snapshot) setState((prev) => (prev.settings.length > 0 ? prev : { ...prev, settings: snapshot.value.settings }));
        return undefined;
      });

    // Profile and settings are independent. Starting both together removes one
    // network round trip; the profile can unlock routing before settings settle.
    const [profile, settings] = await Promise.all([profileRequest, settingsRequest]);
    // Kept for a start with no server. Only the general setting is here, which every visitor may read.
    if (profile && settings) {
      const snapshot: InstanceSnapshot = { profile, settings };
      instanceRef.current = snapshot;
      void saveSnapshot("instance", "", snapshot);
    }
    setState((prev) => ({
      ...prev,
      isInitialized: true,
      isLoading: false,
    }));
  }, [loadProfile]);

  const fetchSettings = useCallback(async (keys: InstanceSetting_Key[]) => {
    const names = keys
      .filter((key) => key !== InstanceSetting_Key.ACCESS)
      .map(buildInstanceSettingName)
      .filter((name) => !fetchedSettingsRef.current.has(name));
    if (names.length === 0) {
      return;
    }

    for (const name of names) {
      fetchedSettingsRef.current.add(name);
    }

    try {
      const response = await instanceServiceClient.batchGetInstanceSettings({ names });
      const fetchedNames = new Set(response.instanceSettings.map((setting) => setting.name));
      setState((prev) => ({
        ...prev,
        settings: [...prev.settings.filter((setting) => !fetchedNames.has(setting.name)), ...response.instanceSettings],
      }));
    } catch (error) {
      for (const name of names) {
        fetchedSettingsRef.current.delete(name);
      }
      throw error;
    }
  }, []);

  const fetchSetting = useCallback(async (key: InstanceSetting_Key) => {
    // ACCESS is always fetched and cached by useAccessSetting.
    if (key === InstanceSetting_Key.ACCESS) {
      return;
    }

    const name = buildInstanceSettingName(key);
    if (fetchedSettingsRef.current.has(name)) {
      return;
    }
    fetchedSettingsRef.current.add(name);
    try {
      const setting = await instanceServiceClient.getInstanceSetting({ name });
      setState((prev) => ({
        ...prev,
        settings: [...prev.settings.filter((s) => s.name !== setting.name), setting],
      }));
    } catch (error) {
      fetchedSettingsRef.current.delete(name);
      throw error;
    }
  }, []);

  const updateSetting = useCallback(
    async (setting: InstanceSetting) => {
      const isAccessSetting = setting.value.case === "accessSetting";
      const updatedSetting = isAccessSetting
        ? await updateAccessSetting(setting)
        : await instanceServiceClient.updateInstanceSetting({ instanceSetting: setting });
      setState((prev) => ({
        ...prev,
        profile:
          updatedSetting.value.case === "accessSetting"
            ? {
                ...prev.profile,
                accessMode: updatedSetting.value.value.accessMode,
              }
            : updatedSetting.value.case === "aiSetting"
              ? {
                  ...prev.profile,
                  // The server only stores a capability with a provider and a model, so a set one is ready.
                  aiFeatures: create(InstanceProfile_AIFeaturesSchema, {
                    transcription: !!updatedSetting.value.value.transcription,
                    tagSuggestions: !!updatedSetting.value.value.textGeneration,
                    semanticSearch: !!updatedSetting.value.value.embedding,
                  }),
                }
              : prev.profile,
        settings: isAccessSetting ? prev.settings : [...prev.settings.filter((s) => s.name !== updatedSetting.name), updatedSetting],
      }));
    },
    [updateAccessSetting],
  );

  // Memoize context value to prevent unnecessary re-renders of consumers
  const value = useMemo(
    () => ({
      ...state,
      accessSetting,
      generalSetting,
      storageSetting,
      notificationSetting,
      aiSetting,
      initialize,
      refreshProfile,
      fetchSetting,
      fetchSettings,
      updateSetting,
    }),
    [
      state,
      accessSetting,
      generalSetting,
      storageSetting,
      notificationSetting,
      aiSetting,
      initialize,
      refreshProfile,
      fetchSetting,
      fetchSettings,
      updateSetting,
    ],
  );

  return <InstanceContext.Provider value={value}>{children}</InstanceContext.Provider>;
}

export function useInstance() {
  const context = useContext(InstanceContext);
  if (!context) {
    throw new Error("useInstance must be used within InstanceProvider");
  }
  return context;
}
