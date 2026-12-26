import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Button } from "@usememos/ui";
import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DrawingSheet } from "@/components/DrawingSheet";
import { useAuth } from "@/contexts/AuthContext";
import { useInstance } from "@/contexts/InstanceContext";
import { useSpaceByName } from "@/contexts/SpaceContext";
import useCurrentUser from "@/hooks/useCurrentUser";
import { updateDevicePreferences, useDevicePreferences } from "@/hooks/useDevicePreferences";
import { useSourceMode } from "@/hooks/useSourceMode";
import { extractSpaceUidFromName } from "@/lib/space-display";
import { showErrorToast, toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { Memo } from "@/types/proto/api/memo_service_pb";

import { useTranslate } from "@/utils/i18n";
import {
  AudioRecorderPanel,
  EditorContent,
  EditorMetadata,
  FixedSpace,
  FocusModeExitButton,
  FocusModeFrame,
  TimestampPopover,
} from "./components";
import { DraftTime } from "./components/DraftTime";
import { EditorSuggestions } from "./components/EditorSuggestions";
import { draftKeyFor } from "./draftKey";
import type { EditorFileOrigin } from "./extensions";
import {
  editDraftBaseOf,
  splitInlineLocalFiles,
  toLocalFiles,
  useAttachmentTranscription,
  useAudioRecorder,
  useAutoSave,
  useAutoSaveToServer,
  useBlobUrls,
  useDrawing,
  useFocusMode,
  useInlineImageUpload,
  useMemoInit,
  useMemoSave,
} from "./hooks";
import { useTagSuggestions } from "./hooks/useTagSuggestions";
import { canChooseSpaceFor, memoUpdateTimeKey } from "./initialState";
import { cacheService, type EditorDraft, errorService, transcriptionService } from "./services";
import { useEditorContext, useEditorSelector } from "./state";
import { EditorToolbar } from "./Toolbar";
import type { EditSessionProps } from "./types";
import type { LocalFile } from "./types/attachment";
import type { EditorController, EditorPosition } from "./types/editorController";

/**
 * An editing session over the draft store MemoEditor provides: the editor with the
 * composer's chrome around it (timestamp, attachments, suggestions, toolbar, focus
 * mode, audio recording), the draft persisted while it is open, and the save that
 * writes the memo through the memo mutations. A host that presents the editor
 * in a dialog supplies `onFocusModeExit`; its presence is what makes an instance
 * hosted, so focus mode starts on and stays on.
 */
export const EditSession: React.FC<EditSessionProps> = ({
  className,
  draftKey,
  frameless,
  timestampLead,
  memo,
  initialMemo = memo,
  parentMemoName,
  parentSpace,
  suggestions = [],
  defaultSpace,
  defaultVisibility,
  autoFocus,
  onFocusModeExit,
  onFocusModeChange,
  placeholder,
  defaultCreateTime,
  onConfirm,
  onCancel,
  onSavingChange,
  onUseCurrentMemo,
}) => {
  const t = useTranslate();
  const currentUser = useCurrentUser();
  const { fullWidth, autoSaveMemo } = useDevicePreferences();
  const editorRef = useRef<EditorController>(null);
  const { actions, dispatch, getState } = useEditorContext();
  // Subscribe only to the low-frequency slices this component renders from, so
  // typing (which changes content) does not re-render the editor shell and its
  // toolbar/metadata children.
  const isFocusMode = useEditorSelector((s) => s.ui.isFocusMode);
  // Let the grid release the tile before the fixed dialog's first paint.
  useLayoutEffect(() => {
    onFocusModeChange?.(isFocusMode);
  }, [isFocusMode, onFocusModeChange]);
  const isSaving = useEditorSelector((s) => s.ui.isLoading.saving);
  const hasTimestamp = useEditorSelector((s) => Boolean(s.timestamps.createTime));
  const { userGeneralSetting } = useAuth();
  const { profile } = useInstance();
  const [isAudioRecorderOpen, setIsAudioRecorderOpen] = useState(false);
  const [isTranscribingAudio, setIsTranscribingAudio] = useState(false);
  const { createBlobUrl } = useBlobUrls();
  const saveMediaMetadata = userGeneralSetting?.saveMediaMetadata ?? false;
  const inlineImageUpload = useInlineImageUpload(editorRef);
  const toDrawingFile = useCallback(
    (file: File) => toLocalFiles([file], { createBlobUrl, saveMediaMetadata })[0],
    [createBlobUrl, saveMediaMetadata],
  );
  const drawing = useDrawing(toDrawingFile);

  const memoName = memo?.name;
  // Auto-save can create a memo from a new draft. Keep following it by name so later saves
  // update it instead of creating another one; the host still owns the original prop.
  const [autoSavedName, setAutoSavedName] = useState<string | undefined>(memoName);
  // Whether an auto-save has written this session's text, so an explicit Save can commit it.
  const [autoSaved, setAutoSaved] = useState(false);
  const showTimestamp = Boolean(memoName || defaultCreateTime || hasTimestamp);
  // Replies are never placed independently: a comment's Space is its parent's,
  // which also makes the Space audience available to it. An edited top-level memo
  // can change its Space; a new one can unless its host fixes the target (e.g.
  // composing inside a Space).
  const draftSpace = useEditorSelector((s) => s.metadata.space);
  const canChooseSpace = canChooseSpaceFor({ memo, currentUser, parentMemoName, defaultSpace });
  const editorSpace = memo ? draftSpace : parentMemoName ? parentSpace : (defaultSpace ?? draftSpace);
  // The instance says which AI features are ready; how they are configured is the admin's to see.
  const canTranscribe = Boolean(profile.aiFeatures?.transcription);

  // Source mode only changes how the text is edited, so every composer offers it.
  const [editorMode, setEditorMode] = useSourceMode();
  const isSourceMode = editorMode === "source";
  const sourceMode = { isSourceMode, onToggle: () => setEditorMode(isSourceMode ? "rich" : "source") };

  const { isInitialized } = useMemoInit({ editorRef, draftKey, autoFocus, mode: editorMode });
  // Once a new draft has been saved, its recovery copy belongs to the memo it created,
  // not to the `new:` key it started with.
  const savedDraftKey =
    autoSavedName && autoSavedName !== memoName
      ? cacheService.key(currentUser?.name ?? "", draftKeyFor({ kind: "edit", name: autoSavedName }))
      : draftKey;
  const autoSaveEnabled = Boolean(autoSaveMemo && currentUser && isInitialized);
  const isComment = Boolean(parentMemoName || memo?.parent);
  const contextualSuggestions = memo || parentMemoName ? [] : suggestions;
  const canSuggestTags = Boolean(currentUser && !isComment && isInitialized && profile.aiFeatures?.tagSuggestions);
  const requestTags = useTagSuggestions();
  const suggestTags = canSuggestTags && !isSaving ? requestTags : undefined;
  // An edit keeps a draft too, stamped with the memo's update time when the edit began, so
  // text typed into it survives a reload. The base is taken once: the memo may be saved
  // elsewhere while this session is open, and the draft still belongs to the version it started from.
  // A draft restored over a memo that was saved again since keeps the stamp it had, until
  // the user chooses: stamping it with the memo's new time would hide the choice after a reload.
  const [editDraftBase, setEditDraftBase] = useState(() => {
    if (!memo) return undefined;
    const base = editDraftBaseOf(memo);
    const restored = getState().restoredEditDraft;
    return restored?.memoChanged ? { ...base, baseUpdateTime: restored.baseUpdateTime } : base;
  });
  // A save diffs the draft against the memo as this edit began, not as the server has it
  // now, so a field saved elsewhere while the session is open is not overwritten.
  const [baseMemo, setBaseMemo] = useState(initialMemo);
  const keepRestoredDraft = () => {
    if (memo) {
      setEditDraftBase(editDraftBaseOf(memo));
      setBaseMemo(memo);
    }
    dispatch(actions.setRestoredEditDraft(undefined));
  };
  const restoredDraftConflicts = useEditorSelector((s) => Boolean(s.restoredEditDraft?.memoChanged));

  useEffect(() => {
    onSavingChange?.(isSaving);
  }, [isSaving, onSavingChange]);

  // After a background save, keep the recovery draft in step with the memo the server now
  // holds: a stale stamp would look like a conflict on reload, and a `new:` key would
  // rebuild a fresh draft that a later save would duplicate.
  const handleAutoSaved = useCallback((savedName: string, updateTime: Memo["updateTime"] | undefined, submitted: EditorDraft) => {
    setAutoSavedName(savedName);
    setAutoSaved(true);
    const stamp = updateTime ? timestampDate(updateTime).toISOString() : memoUpdateTimeKey({ updateTime });
    // The submitted draft, not the current store: text typed while the save was in flight
    // must still differ from the base, or its recovery copy would be dropped.
    setEditDraftBase({ baseUpdateTime: stamp, pristine: submitted });
  }, []);
  // An explicit save commits the memo. The inline composer stays mounted for the next memo,
  // so forget the identity it just saved; otherwise the next save would overwrite that memo.
  const handleConfirm = useCallback(
    (savedName: string) => {
      if (!memo) {
        setAutoSavedName(undefined);
        setAutoSaved(false);
        setEditDraftBase(undefined);
      }
      onConfirm?.(savedName);
    },
    [memo, onConfirm],
  );
  useEffect(() => {
    // useAutoSave flushes its old key when the key changes; clear it again afterwards so
    // the identity switch does not resurrect the `new:` draft.
    if (autoSavedName && autoSavedName !== memoName) cacheService.clear(draftKey);
  }, [autoSavedName, memoName, draftKey]);

  // Auto-save content to localStorage (subscribes to the store internally).
  const { discardDraft } = useAutoSave(savedDraftKey, isInitialized, editDraftBase, memo ? undefined : defaultCreateTime);

  const { containerRef: editorContainerRef, placeholderHeight } = useFocusMode(isFocusMode, editorRef);

  // Only a change of calendar day overrides the timestamps restored on mount.
  const previousDefaultTime = useRef(defaultCreateTime);
  useEffect(() => {
    if (memo || !isInitialized || previousDefaultTime.current?.getTime() === defaultCreateTime?.getTime()) return;
    previousDefaultTime.current = defaultCreateTime;
    dispatch(
      actions.setTimestamps({
        createTime: defaultCreateTime,
        updateTime: defaultCreateTime,
      }),
    );
  }, [defaultCreateTime, memo, isInitialized, actions, dispatch]);

  const insertTranscribedText = useCallback(
    (text: string) => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.insertMarkdown(text);
      // Save becomes available before the editor reports this change on the next frame.
      dispatch(actions.updateContent(editor.getMarkdown()));
    },
    [actions, dispatch],
  );

  const { transcribeAttachment, transcribingAttachment } = useAttachmentTranscription(insertTranscribedText);

  const handleTranscribeRecordedAudio = useCallback(
    async (localFile: LocalFile) => {
      if (!canTranscribe) {
        dispatch(actions.addLocalFile(localFile));
        setIsTranscribingAudio(false);
        setIsAudioRecorderOpen(false);
        return;
      }

      try {
        const text = (await transcriptionService.transcribeFile(localFile.file)).trim();
        if (!text) {
          dispatch(actions.addLocalFile(localFile));
          showErrorToast(t("editor.audio-recorder.transcribe-empty"));
          return;
        }

        insertTranscribedText(text);
        toast.add({ title: t("editor.audio-recorder.transcribe-success"), type: "success" });
      } catch (error) {
        console.error(error);
        showErrorToast(errorService.getErrorMessage(error) || t("editor.audio-recorder.transcribe-error"));
        dispatch(actions.addLocalFile(localFile));
      } finally {
        setIsTranscribingAudio(false);
        setIsAudioRecorderOpen(false);
      }
    },
    [actions, canTranscribe, dispatch, insertTranscribedText, t],
  );

  const audioRecorder = useAudioRecorder({
    onRecordingComplete: (localFile, mode) => {
      if (mode === "transcribe") {
        void handleTranscribeRecordedAudio(localFile);
        return;
      }

      dispatch(actions.addLocalFile(localFile));
      setIsAudioRecorderOpen(false);
    },
    onRecordingEmpty: (mode) => {
      if (mode === "transcribe") {
        setIsTranscribingAudio(false);
        showErrorToast(t("editor.audio-recorder.transcribe-empty"));
      }
      setIsAudioRecorderOpen(false);
    },
  });

  // Mirror the recorder's busy state into the store so validationService.canSave
  // (consumed here and by EditorToolbar) can block saves mid-recording without
  // the reducer owning the recorder's full state.
  useEffect(() => {
    dispatch(actions.setRecorderBusy(audioRecorder.isBusy));
  }, [audioRecorder.isBusy, actions, dispatch]);

  // Both transcription paths insert into the draft when they land, so saving
  // waits for either one; the recorder itself is idle by then.
  useEffect(() => {
    dispatch(actions.setLoading("transcribing", isTranscribingAudio || Boolean(transcribingAttachment)));
  }, [isTranscribingAudio, transcribingAttachment, actions, dispatch]);

  useEffect(() => {
    if (!isAudioRecorderOpen) {
      return;
    }

    if (audioRecorder.status === "error" || audioRecorder.status === "unsupported") {
      showErrorToast(audioRecorder.error || t("editor.audio-recorder.error-description"));
      setIsAudioRecorderOpen(false);
    }
  }, [isAudioRecorderOpen, audioRecorder.error, audioRecorder.status, t]);

  const rememberCursor = useCallback(() => {
    const cursor = editorRef.current?.getSelection();
    if (cursor !== undefined) {
      cacheService.saveCursor(draftKey, cursor, editorMode);
    }
  }, [draftKey, editorMode]);

  // Escape and backdrop clicks dismiss the host directly. Capture the selection
  // before the child editor unmounts. A successful save already reset the draft.
  useLayoutEffect(() => {
    if (!onFocusModeExit) return;
    return () => {
      if (getState().content) rememberCursor();
    };
  }, [getState, onFocusModeExit, rememberCursor]);

  // Escape and backdrop clicks only change the current view. Remember explicit
  // choices from the Focus mode menu item and the minimize button.
  const toggleFocusMode = () => dispatch(actions.toggleFocusMode());
  const handleFocusModeChoice = () => {
    if (memo && !isComment) updateDevicePreferences({ editInFocusMode: !isFocusMode });
    toggleFocusMode();
  };

  const handleCancel = useCallback(() => {
    rememberCursor();
    dispatch({ type: "SET_TAG_SUGGESTIONS", payload: undefined });
    // Cancelling an edit gives it up, so its draft goes too. A new memo's draft stays.
    if (memo) discardDraft();
    onCancel?.();
  }, [discardDraft, dispatch, memo, onCancel, rememberCursor]);

  const handleStartAudioRecording = async () => {
    setIsAudioRecorderOpen(true);
    await audioRecorder.startRecording();
  };

  const handleAudioRecorderClick = () => {
    if (audioRecorder.isBusy) {
      return;
    }

    void handleStartAudioRecording();
  };

  /**
   * Single ingest point for files the editor receives. Inline placement writes
   * images into the text (at `position`, else the caret) and attaches the rest;
   * otherwise everything joins the attachment list.
   */
  const handleFiles = useCallback(
    (files: File[], placement: { inline: false } | { inline: true; position?: EditorPosition | null }) => {
      if (getState().ui.isLoading.saving) return;
      const localFiles = toLocalFiles(files, { createBlobUrl, saveMediaMetadata });
      const { inline, attachments } = placement.inline ? splitInlineLocalFiles(localFiles) : { inline: [], attachments: localFiles };
      attachments.forEach((file) => dispatch(actions.addLocalFile(file)));
      if (placement.inline) inlineImageUpload.insertLocalImages(inline, placement.position);
    },
    [actions, createBlobUrl, dispatch, getState, inlineImageUpload.insertLocalImages, saveMediaMetadata],
  );

  /** The ＋ menu's Insert image: inline at the caret. */
  const handleInsertImages = useCallback((files: File[]) => handleFiles(files, { inline: true }), [handleFiles]);

  /**
   * A drop inlines images where they landed. A paste carries no placement
   * gesture, so it attaches like the ＋ menu's upload; the attachment list's
   * own Insert action is how a pasted image becomes inline.
   */
  const handleEditorFiles = useCallback(
    (files: File[], origin: EditorFileOrigin) =>
      handleFiles(files, origin.source === "drop" ? { inline: true, position: origin.position } : { inline: false }),
    [handleFiles],
  );

  const handleCancelAudioRecording = () => {
    setIsTranscribingAudio(false);
    audioRecorder.resetRecording();
    setIsAudioRecorderOpen(false);
  };

  const handleTranscribeAudioRecording = () => {
    if (!canTranscribe || isTranscribingAudio) {
      return;
    }

    setIsTranscribingAudio(true);
    const didStop = audioRecorder.stopRecording("transcribe");
    if (!didStop) {
      setIsTranscribingAudio(false);
    }
  };

  const space = useSpaceByName(editorSpace);
  const handleSave = useMemoSave({
    spaceTitle: space?.title || (editorSpace ? extractSpaceUidFromName(editorSpace) : undefined),
    memoName: autoSavedName,
    baseMemo,
    onBaseMemoChange: setBaseMemo,
    parentMemoName,
    parentSpace,
    defaultSpace,
    defaultVisibility,
    defaultCreateTime,
    discardDraft,
    onConfirm: handleConfirm,
    onCancel: onCancel ? handleCancel : undefined,
    alreadySaved: autoSaved,
    onFilesAdopted: drawing.adoptFiles,
  });

  const footer = (
    <>
      <div className={cn("w-full flex flex-col gap-2", isFocusMode && "memo-focus-metadata")}>
        <EditorMetadata
          memoName={memoName}
          uploadingLocalFileURLs={inlineImageUpload.uploadingLocalFileURLs}
          onInsertAttachments={inlineImageUpload.insertRemoteImages}
          onInsertLocalFiles={inlineImageUpload.insertLocalImages}
          onTranscribeAttachment={canTranscribe ? transcribeAttachment : undefined}
          transcribingAttachment={transcribingAttachment}
          transcriptionDisabled={isSaving || audioRecorder.isBusy || isTranscribingAudio}
          onEditDrawing={drawing.openExisting}
          openingDrawing={drawing.opening}
        />
        {!isComment && isInitialized && (contextualSuggestions.length > 0 || canSuggestTags) && (
          <EditorSuggestions onRetry={suggestTags} suggestions={contextualSuggestions} controllerRef={editorRef} space={editorSpace} />
        )}
      </div>
      <EditorToolbar
        onSave={handleSave}
        onCancel={onCancel && !onFocusModeExit ? handleCancel : undefined}
        memoName={memoName}
        creator={memo?.creator}
        parentMemoName={parentMemoName}
        space={editorSpace}
        canChooseSpace={canChooseSpace}
        defaultVisibility={defaultVisibility}
        onAudioRecorderClick={handleAudioRecorderClick}
        onExpand={isFocusMode ? undefined : handleFocusModeChoice}
        sourceMode={sourceMode}
        onInsertImages={handleInsertImages}
        onDrawingClick={drawing.openNew}
      />
    </>
  );

  const backgroundSave = useMemoSave({
    spaceTitle: space?.title || (editorSpace ? extractSpaceUidFromName(editorSpace) : undefined),
    memoName: autoSavedName,
    parentMemoName,
    parentSpace,
    defaultSpace,
    defaultVisibility,
    defaultCreateTime,
    discardDraft,
    background: true,
    onBackgroundSaved: handleAutoSaved,
    onFilesAdopted: drawing.adoptFiles,
  });

  useAutoSaveToServer({
    enabled: autoSaveEnabled,
    save: backgroundSave,
  });

  return (
    <>
      {isFocusMode && placeholderHeight > 0 && (
        <div aria-hidden className={cn("w-full", className)} style={{ height: placeholderHeight }} />
      )}

      <FocusModeFrame
        ref={editorContainerRef}
        footer={footer}
        hosted={Boolean(onFocusModeExit)}
        expanded={isFocusMode}
        onCollapse={toggleFocusMode}
        className={cn(
          "group w-full flex flex-col justify-between items-start gap-2",
          // The unfilled header controls need less space above than the solid Save button needs below.
          (!frameless || isFocusMode) && "relative bg-mu-surface rounded-mu-lg border border-mu-line/70 px-4 pt-3 pb-4",
          isFocusMode &&
            cn("memo-focus-frame fixed z-(--mu-layer-overlay) gap-3 rounded-mu-2xl border-mu-edge", !fullWidth && "md:max-w-2xl"),
          !isFocusMode && className,
        )}
      >
        {/* Formatting is the editor's own: its toolbar appears over selected
            text, and the slash menu and Markdown shortcuts change block types.
            Focus mode always shows the memo's time ("Now" before it has one) and adds
            the button that leaves the current frame — minimize inline, close when hosted. */}
        {(showTimestamp || isFocusMode) && (
          <div className={cn("flex w-full items-center gap-1.5", isFocusMode ? "mu-compact shrink-0 h-7" : "h-6")}>
            {timestampLead}
            {isFocusMode && !canChooseSpace && editorSpace && <FixedSpace name={editorSpace} />}
            {memo ? <TimestampPopover /> : <DraftTime defaultCreateTime={defaultCreateTime} onCommit={() => editorRef.current?.focus()} />}
            {isFocusMode && (
              <div className="ms-auto -me-1">
                <FocusModeExitButton action={onFocusModeExit ? "close" : "minimize"} onExit={onFocusModeExit ?? handleFocusModeChoice} />
              </div>
            )}
          </div>
        )}

        {restoredDraftConflicts && (
          <div role="status" className="flex w-full flex-wrap items-center gap-2 rounded-mu-md bg-mu-warning-soft px-3 py-2">
            <span className="min-w-0 flex-1 mu-caption text-mu-text">{t("offline.draft-changed")}</span>
            <Button size="sm" variant="ghost" onClick={keepRestoredDraft}>
              {t("offline.keep-draft")}
            </Button>
            {onUseCurrentMemo && (
              <Button
                size="sm"
                onClick={() => {
                  discardDraft();
                  onUseCurrentMemo(isFocusMode);
                }}
              >
                {t("offline.use-current")}
              </Button>
            )}
          </div>
        )}

        {/* Editor content grows to fill available space in focus mode */}
        <EditorContent
          ref={editorRef}
          placeholder={placeholder}
          sourceMode={sourceMode}
          onSubmit={handleSave}
          onFocusModeExit={isFocusMode ? (onFocusModeExit ?? toggleFocusMode) : undefined}
          onSuggestTags={suggestTags}
          onFiles={handleEditorFiles}
        />

        {isAudioRecorderOpen && (audioRecorder.isBusy || isTranscribingAudio) && (
          <AudioRecorderPanel
            audioRecorder={{ status: audioRecorder.status, elapsedSeconds: audioRecorder.elapsedSeconds }}
            mediaStream={audioRecorder.recordingStream}
            onStop={audioRecorder.stopRecording}
            onCancel={handleCancelAudioRecording}
            onTranscribe={handleTranscribeAudioRecording}
            canTranscribe={canTranscribe}
            isTranscribing={isTranscribingAudio}
          />
        )}
      </FocusModeFrame>

      {drawing.session && (
        <Suspense fallback={null}>
          <DrawingSheet
            key={drawing.session.id}
            mode={drawing.session.mode}
            initialScene={drawing.session.scene}
            background={drawing.session.background}
            onDone={drawing.done}
            onClose={drawing.close}
          />
        </Suspense>
      )}
    </>
  );
};
