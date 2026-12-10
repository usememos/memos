import { create } from "@bufbuild/protobuf";
import { useCallback, useLayoutEffect, useRef } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useUpdateUserEditorSetting } from "@/hooks/useUserQueries";
import { handleError } from "@/lib/error";
import { showErrorToast } from "@/lib/toast";
import { type UserSetting_EditorSetting, UserSetting_EditorSettingSchema } from "@/types/proto/api/user_service_pb";

/** The account's EDITOR setting fields a client changes. */
export interface EditorSettingPatch {
  sourceMode?: boolean;
  focusMode?: boolean;
}

const FIELD_PATHS: Record<keyof EditorSettingPatch, string> = {
  sourceMode: "source_mode",
  focusMode: "focus_mode",
};

const withPatch = (setting: UserSetting_EditorSetting | undefined, patch: EditorSettingPatch) =>
  create(UserSetting_EditorSettingSchema, {
    sourceMode: setting?.sourceMode ?? false,
    focusMode: setting?.focusMode ?? false,
    ...patch,
  });

/**
 * Changes the account's EDITOR setting, which every composer on every device shares. Only the
 * patched fields are saved, so a field changed on another device is not overwritten. A change
 * applies at once, and if saving it fails only its own fields go back, so a later change that
 * did save stays.
 */
export const useUpdateEditorSetting = (): ((patch: EditorSettingPatch) => void) => {
  const { currentUser, userEditorSetting, setUserEditorSetting } = useAuth();
  const { mutate: updateUserEditorSetting } = useUpdateUserEditorSetting(currentUser?.name);
  // The setting as last applied, so quick successive changes and a late failure build on it.
  const latest = useRef(userEditorSetting);
  useLayoutEffect(() => {
    latest.current = userEditorSetting;
  }, [userEditorSetting]);

  return useCallback(
    (patch: EditorSettingPatch) => {
      const keys = Object.keys(patch) as (keyof EditorSettingPatch)[];
      const before: EditorSettingPatch = {};
      for (const key of keys) before[key] = latest.current?.[key] ?? false;
      const apply = (setting: UserSetting_EditorSetting) => {
        latest.current = setting;
        setUserEditorSetting(setting);
      };

      const editorSetting = withPatch(latest.current, patch);
      apply(editorSetting);
      updateUserEditorSetting(
        { editorSetting, paths: keys.map((key) => FIELD_PATHS[key]) },
        {
          onError: (error) => {
            apply(withPatch(latest.current, before));
            handleError(error, showErrorToast);
          },
        },
      );
    },
    [setUserEditorSetting, updateUserEditorSetting],
  );
};

/** Whether an existing memo opens for editing in focus mode, from the account's EDITOR setting. */
export const useEditInFocusMode = (): [boolean, (focusMode: boolean) => void] => {
  const { userEditorSetting } = useAuth();
  const updateEditorSetting = useUpdateEditorSetting();
  const setFocusMode = useCallback((focusMode: boolean) => updateEditorSetting({ focusMode }), [updateEditorSetting]);
  return [userEditorSetting?.focusMode ?? false, setFocusMode];
};
