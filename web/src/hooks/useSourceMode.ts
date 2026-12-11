import type { EditorMode } from "@usememos/editor";
import { useCallback } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useUpdateEditorSetting } from "@/hooks/useEditorSetting";

/**
 * The memo editor's mode, saved to the account's EDITOR setting so every composer on every device shares it.
 * A change applies at once and is reverted if saving it fails.
 */
export const useSourceMode = (): [EditorMode, (mode: EditorMode) => void] => {
  const { userEditorSetting } = useAuth();
  const updateEditorSetting = useUpdateEditorSetting();
  const mode: EditorMode = userEditorSetting?.sourceMode ? "source" : "rich";
  const setMode = useCallback((next: EditorMode) => updateEditorSetting({ sourceMode: next === "source" }), [updateEditorSetting]);
  return [mode, setMode];
};
