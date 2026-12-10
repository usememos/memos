import { create } from "@bufbuild/protobuf";
import { useCallback } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useUpdateUserEditorSetting } from "@/hooks/useUserQueries";
import { handleError } from "@/lib/error";
import { showErrorToast } from "@/lib/toast";
import { UserSetting_EditorSettingSchema } from "@/types/proto/api/user_service_pb";

/** The account's EDITOR setting fields a client changes. */
export interface EditorSettingPatch {
  sourceMode?: boolean;
  focusMode?: boolean;
}

/**
 * Changes the account's EDITOR setting, which every composer on every device shares. A change
 * applies at once over the current setting and is reverted if saving it fails.
 */
export const useUpdateEditorSetting = (): ((patch: EditorSettingPatch) => void) => {
  const { currentUser, userEditorSetting, setUserEditorSetting } = useAuth();
  const { mutate: updateUserEditorSetting } = useUpdateUserEditorSetting(currentUser?.name);

  return useCallback(
    (patch: EditorSettingPatch) => {
      const previous = userEditorSetting;
      const editorSetting = create(UserSetting_EditorSettingSchema, {
        sourceMode: previous?.sourceMode ?? false,
        focusMode: previous?.focusMode ?? false,
        ...patch,
      });
      setUserEditorSetting(editorSetting);
      updateUserEditorSetting(editorSetting, {
        onError: (error) => {
          setUserEditorSetting(previous);
          handleError(error, showErrorToast);
        },
      });
    },
    [setUserEditorSetting, updateUserEditorSetting, userEditorSetting],
  );
};

/** Whether an existing memo opens for editing in focus mode, from the account's EDITOR setting. */
export const useEditInFocusMode = (): [boolean, (focusMode: boolean) => void] => {
  const { userEditorSetting } = useAuth();
  const updateEditorSetting = useUpdateEditorSetting();
  const setFocusMode = useCallback((focusMode: boolean) => updateEditorSetting({ focusMode }), [updateEditorSetting]);
  return [userEditorSetting?.focusMode ?? false, setFocusMode];
};
