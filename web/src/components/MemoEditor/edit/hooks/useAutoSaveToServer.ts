import { useEffect, useRef } from "react";
import type { EditorState } from "../state";
import { useEditorStore } from "../state";

/**
 * How long the editor must be idle before its changes are written to the server. Long
 * enough that writing is not interrupted by a pause in typing; raise to `60_000` for once
 * a minute.
 */
export const AUTO_SAVE_DELAY = 30_000;

/**
 * Everything the save writes, reduced to a comparable value. Timestamp and UI flags are
 * deliberately absent: a save itself must not schedule another save.
 */
const saveSignature = (state: EditorState): string =>
  JSON.stringify({
    content: state.content,
    attachments: state.metadata.attachments.map((attachment) => attachment.name),
    relations: state.metadata.relations,
    location: state.metadata.location,
    space: state.metadata.space,
    visibility: state.metadata.visibility,
    localFiles: state.localFiles.map((file) => file.previewUrl),
    attachmentOrder: state.attachmentOrder,
  });

interface UseAutoSaveToServerOptions {
  enabled: boolean;
  /** The save to run; normally `useMemoSave` in its background mode. */
  save: () => Promise<void>;
}

/**
 * Writes the draft to the server after a short pause in editing. Unlike `useAutoSave`,
 * which keeps a recovery copy in localStorage, this reaches the server through the same
 * pipeline as pressing Save. It reads the editor store directly so typing does not
 * re-render the session, and it never saves on mount: a restored draft is left alone
 * until the user changes something.
 */
export function useAutoSaveToServer({ enabled, save }: UseAutoSaveToServerOptions): void {
  const store = useEditorStore();
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    if (!enabled) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const baseline = saveSignature(store.getState());
    let lastSignature = baseline;

    const schedule = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        if (store.getState().ui.isLoading.saving) {
          // Let the in-flight save settle, then retry with the latest state instead of
          // dropping the edit that arrived while it was writing.
          schedule();
          return;
        }
        lastSignature = saveSignature(store.getState());
        void saveRef.current();
      }, AUTO_SAVE_DELAY);
    };

    const unsubscribe = store.subscribe(() => {
      if (saveSignature(store.getState()) !== lastSignature) schedule();
    });

    return () => {
      unsubscribe();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [enabled, store]);
}
