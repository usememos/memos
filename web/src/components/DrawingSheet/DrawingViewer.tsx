import type { Scene } from "@usememos/canvas";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { uploadService } from "@/components/MemoEditor/edit/services/uploadService";
import { memoServiceClient } from "@/connect";
import useCurrentUser from "@/hooks/useCurrentUser";
import { useMemoEditLock } from "@/hooks/useMemoEditLock";
import { useUpdateMemo } from "@/hooks/useMemoQueries";
import { getMemoEditLockMessage } from "@/lib/error";
import { showErrorToast } from "@/lib/toast";
import type { Attachment } from "@/types/proto/api/attachment_service_pb";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import { useTranslate } from "@/utils/i18n";
import { canManageAttachment, canManageMemo } from "@/utils/user";
import DrawingSheet from "./DrawingSheet";
import { DrawingActionError, fetchDrawingFile, readDrawing, sceneContent } from "./drawing";

export interface DrawingViewerProps {
  attachment: Attachment;
  memo: Pick<Memo, "name" | "attachments">;
  canEdit: boolean;
  annotate?: boolean;
  onClose: () => void;
  onNoScene: () => void;
}

interface DrawingUploadReceipt {
  attachment: Attachment;
  sessionId: string;
  scene?: Scene;
}

const DrawingViewer = ({ attachment: initialAttachment, memo, canEdit, annotate = false, onClose, onNoScene }: DrawingViewerProps) => {
  const t = useTranslate();
  const currentUser = useCurrentUser();
  const { mutateAsync: updateMemo } = useUpdateMemo(memo.name);
  const [attachment, setAttachment] = useState(initialAttachment);
  const [scene, setScene] = useState<Scene>();
  const [background, setBackground] = useState<Blob>();
  const [isEditing, setIsEditing] = useState(false);
  const latestSession = useRef<string>(undefined);
  const stopEditing = () => {
    latestSession.current = undefined;
    setIsEditing(false);
  };
  const editLock = useMemoEditLock(isEditing ? memo.name : undefined, stopEditing);
  const lock = editLock?.validating ? undefined : editLock;
  const sessionId = lock?.sessionId;
  const [forceCopy, setForceCopy] = useState(false);
  const [submissionPending, setSubmissionPending] = useState(false);
  const receipt = useRef<DrawingUploadReceipt>(undefined);
  const baseline = useRef<string | undefined>(undefined);
  const conflictSnapshot = useRef<{ scene?: Scene; sessionId: string }>(undefined);
  const accountName = currentUser?.name;
  const [initialAccountName] = useState(accountName);
  const latestAccount = useRef(accountName);
  useLayoutEffect(() => {
    latestSession.current = sessionId;
    latestAccount.current = accountName;
    return () => {
      latestSession.current = undefined;
      latestAccount.current = undefined;
    };
  }, [sessionId, accountName]);
  const showNoScene = useEffectEvent(onNoScene);
  const failToOpen = useEffectEvent(() => {
    showErrorToast(t("editor.drawing.open-failed"));
    onClose();
  });
  useEffect(() => {
    const controller = new AbortController();
    fetchDrawingFile(initialAttachment, { signal: controller.signal })
      .then(readDrawing)
      .then((content) => {
        if (controller.signal.aborted) return;
        if (content.scene) {
          setScene(content.scene);
          baseline.current = sceneContent(content.scene);
        } else if (annotate) {
          setBackground(content.background);
          setIsEditing(true);
        } else showNoScene();
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        console.error(error);
        failToOpen();
      });
    return () => controller.abort();
  }, [initialAttachment, annotate]);

  const saveEdit = async (file: File) => {
    if (!lock) throw new DrawingActionError("memo.edit-lock-lost");
    const checkSession = () => {
      if (!currentUser || initialAccountName !== latestAccount.current) throw new DrawingActionError("editor.drawing.unavailable");
      if (latestSession.current !== lock.sessionId) throw new DrawingActionError("memo.edit-lock-lost");
    };
    checkSession();
    const current = await memoServiceClient.getMemo({ name: memo.name });
    checkSession();
    const source = current.attachments.find((item) => item.name === attachment.name);
    if (!canEdit || !canManageMemo(current, currentUser) || !source) throw new DrawingActionError("editor.drawing.unavailable");
    const replace = !background && !forceCopy && canManageAttachment(source, currentUser);
    let uploaded = receipt.current;
    const replacement = uploaded?.attachment.name === source.name ? uploaded : undefined;
    if ((replace && !uploaded) || (replacement && replacement.sessionId !== lock.sessionId)) {
      const original = await readDrawing(await fetchDrawingFile(source, { cache: "no-store" }));
      checkSession();
      const expected = replacement ? replacement.scene && sceneContent(replacement.scene) : baseline.current;
      if (!original.scene || sceneContent(original.scene) !== expected) {
        // Keep the in-progress canvas. The next save will write it as a copy.
        conflictSnapshot.current = { scene: original.scene, sessionId: lock.sessionId };
        receipt.current = undefined;
        setSubmissionPending(false);
        setForceCopy(true);
        throw new DrawingActionError("editor.drawing.changed-save-copy");
      }
      if (replacement) replacement.sessionId = lock.sessionId;
    }
    try {
      if (!uploaded) {
        const saved = await uploadService.uploadFile(
          { file, previewUrl: "", replaces: replace ? source.name : undefined },
          { editSessionId: lock.sessionId },
        );
        uploaded = { attachment: saved, sessionId: lock.sessionId };
        receipt.current = uploaded;
        setSubmissionPending(true);
        uploaded.scene = (await readDrawing(file)).scene;
      }
      checkSession();
      const saved = uploaded.attachment;
      if (saved.name === source.name) {
        await updateMemo({ update: { name: current.name }, updateMask: ["update_time"], editSessionId: lock.sessionId });
      } else {
        const fresh = await memoServiceClient.getMemo({ name: memo.name });
        checkSession();
        if (!canManageMemo(fresh, currentUser) || !fresh.attachments.some((item) => item.name === source.name))
          throw new DrawingActionError("editor.drawing.unavailable");
        const attachments = fresh.attachments.some((item) => item.name === saved.name)
          ? fresh.attachments
          : fresh.attachments.flatMap((item) => (item.name === source.name ? [item, saved] : [item]));
        await updateMemo({ update: { name: fresh.name, attachments }, updateMask: ["attachments"], editSessionId: lock.sessionId });
      }
      setAttachment(saved);
      if (uploaded.scene) {
        setScene(uploaded.scene);
        baseline.current = sceneContent(uploaded.scene);
      }
      setBackground(undefined);
      setSubmissionPending(false);
      setForceCopy(false);
      receipt.current = undefined;
      conflictSnapshot.current = undefined;
      stopEditing();
    } catch (error) {
      if (getMemoEditLockMessage(error)) {
        stopEditing();
        throw new DrawingActionError("memo.edit-lock-lost");
      }
      if (error instanceof DrawingActionError || !uploaded) throw error;
      throw new DrawingActionError(
        uploaded.attachment.name === source.name ? "editor.drawing.saved-needs-update" : "editor.drawing.bind-failed",
      );
    }
  };

  if (initialAccountName !== accountName) return null;
  return (
    <DrawingSheet
      mode={lock ? (background ? "new" : "edit") : "view"}
      loading={!scene && !background}
      onEdit={canEdit ? () => setIsEditing(true) : undefined}
      initialScene={scene}
      background={background}
      commitLabel={background || forceCopy || !canManageAttachment(attachment, currentUser) ? "editor.drawing.save-copy" : "common.save"}
      submissionPending={submissionPending}
      onDone={saveEdit}
      onDiscard={async () => {
        const conflict = conflictSnapshot.current;
        let accepted = conflict?.scene ?? scene;
        const uploaded = receipt.current;
        const replacement = uploaded?.attachment.name === attachment.name ? uploaded : undefined;
        const observedSessionId = replacement?.sessionId ?? conflict?.sessionId;
        if (observedSessionId && observedSessionId !== lock?.sessionId) {
          // The stored attachment may have changed since that session saw it.
          try {
            const current = await memoServiceClient.getMemo({ name: memo.name });
            const source = current.attachments.find((item) => item.name === attachment.name);
            if (source) {
              const stored = await readDrawing(await fetchDrawingFile(source, { cache: "no-store" }));
              accepted = stored.scene ?? accepted;
            }
          } catch {
            // Restore the last accepted scene if the file cannot be refreshed.
          }
        } else {
          accepted = replacement?.scene ?? accepted;
        }
        if (accepted && accepted !== scene) {
          setScene(accepted);
          baseline.current = sceneContent(accepted);
        }
        receipt.current = undefined;
        conflictSnapshot.current = undefined;
        setSubmissionPending(false);
        setForceCopy(false);
        return accepted;
      }}
      onClose={() => {
        if (!isEditing || background) onClose();
        else stopEditing();
      }}
    />
  );
};

export default DrawingViewer;
