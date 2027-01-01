import { uniqBy } from "lodash-es";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { draftFileId } from "@/lib/offline/drafts";
import { isTransportFailure } from "@/lib/offline/reachability";
import { showErrorToast } from "@/lib/toast";
import type { Attachment } from "@/types/proto/api/attachment_service_pb";
import { isImage, isTIFF } from "@/utils/attachment";
import { useTranslate } from "@/utils/i18n";
import { buildManagedAttachmentMarkdown, canInlineAttachment } from "@/utils/managed-attachment";
import { errorService, uploadService } from "../services";
import { useEditorContext } from "../state";
import { attachmentOfLocalFile, type LocalFile } from "../types/attachment";
import type { EditorController, EditorPosition } from "../types/editorController";

interface UploadEntry {
  localFile: LocalFile;
  attachment?: Attachment;
}

interface UploadJob {
  id: string;
  entries: UploadEntry[];
  representativeIndexes: number[];
  active: boolean;
}

interface InlineLocalFileSplit {
  /** Files that become inline Markdown images; motion groups stay contiguous. */
  inline: LocalFile[];
  /** Indexes into `inline` of the file each reference is written for (the still of a motion group). */
  representativeIndexes: number[];
  /** Everything else, which stays in the attachment list. */
  attachments: LocalFile[];
}

/** A TIFF may come back from the upload as a JPEG, so whether it can be inlined is known only then. */
const mayInline = (localFile: LocalFile): boolean => isImage(localFile.file.type) || isTIFF(localFile.file.type);

/** Single source of truth for which picked files can be inlined and which file represents a motion group. */
export const splitInlineLocalFiles = (localFiles: LocalFile[]): InlineLocalFileSplit => {
  const inline: LocalFile[] = [];
  const representativeIndexes: number[] = [];
  const attachments: LocalFile[] = [];
  const consumedGroups = new Set<string>();

  for (const localFile of localFiles) {
    const groupID = localFile.motionMedia?.groupId;
    if (!groupID) {
      if (mayInline(localFile)) {
        representativeIndexes.push(inline.length);
        inline.push(localFile);
      } else {
        attachments.push(localFile);
      }
      continue;
    }

    if (consumedGroups.has(groupID)) continue;
    consumedGroups.add(groupID);
    const group = localFiles.filter((candidate) => candidate.motionMedia?.groupId === groupID);
    const representative = group.find(mayInline);
    if (!representative) {
      attachments.push(...group);
      continue;
    }
    representativeIndexes.push(inline.length + group.indexOf(representative));
    inline.push(...group);
  }

  return { inline, representativeIndexes, attachments };
};

const createJob = (localFiles: LocalFile[]): UploadJob | undefined => {
  const { inline, representativeIndexes } = splitInlineLocalFiles(localFiles);
  if (inline.length === 0) return undefined;
  return {
    id: uuidv4(),
    entries: inline.map((localFile) => ({ localFile })),
    representativeIndexes,
    active: false,
  };
};

export const useInlineImageUpload = (editorRef: RefObject<EditorController | null>) => {
  const t = useTranslate();
  const { actions, dispatch, getState } = useEditorContext();
  const jobsRef = useRef(new Map<string, UploadJob>());
  const disposedRef = useRef(false);
  const [uploadingLocalFileURLs, setUploadingLocalFileURLs] = useState<ReadonlySet<string>>(new Set());

  /** Publishes everything derived from the live job map; call after any mutation of it. */
  const syncJobState = useCallback(() => {
    const jobs = Array.from(jobsRef.current.values());
    const state = getState();
    const pending = jobs.flatMap((job) => job.entries.filter((entry) => !entry.attachment).map((entry) => entry.localFile));
    dispatch(actions.setPendingInlineImageInsertions(jobs.length, pending));
    const isUploading = jobs.some((job) => job.active);
    if (state.ui.isLoading.uploading !== isUploading) {
      dispatch(actions.setLoading("uploading", isUploading));
    }

    const uploadingURLs = new Set(
      jobs.flatMap((job) =>
        job.active ? job.entries.filter((entry) => !entry.attachment).map((entry) => entry.localFile.previewUrl) : [],
      ),
    );
    setUploadingLocalFileURLs((previous) =>
      previous.size === uploadingURLs.size && [...uploadingURLs].every((url) => previous.has(url)) ? previous : uploadingURLs,
    );
  }, [actions, dispatch, getState]);

  const appendAttachment = useCallback(
    (attachment: Attachment, localPreviewURL: string) => {
      const state = getState();
      dispatch(actions.setMetadata({ attachments: uniqBy([...state.metadata.attachments, attachment], (item) => item.name) }));
      if (state.localFiles.some((localFile) => localFile.previewUrl === localPreviewURL)) {
        dispatch(actions.removeLocalFile(localPreviewURL));
      }
    },
    [actions, dispatch, getState],
  );

  /**
   * Keeps a file that could not upload because the server did not answer: it stays in the
   * draft under an ID chosen now, uploads when the memo is saved, and the text refers to it
   * by that ID already. Returns the attachment it will become.
   */
  const deferUpload = useCallback(
    (localFile: LocalFile): Attachment => {
      const deferred: LocalFile = localFile.attachmentId ? localFile : { ...localFile, attachmentId: draftFileId(localFile.file) };
      const { localFiles } = getState();
      if (localFiles.some((candidate) => candidate.previewUrl === deferred.previewUrl)) {
        dispatch(
          actions.setLocalFiles(localFiles.map((candidate) => (candidate.previewUrl === deferred.previewUrl ? deferred : candidate))),
        );
      } else {
        dispatch(actions.addLocalFile(deferred));
      }
      return attachmentOfLocalFile(deferred) as Attachment;
    },
    [actions, dispatch, getState],
  );

  const finishJob = useCallback(
    (job: UploadJob) => {
      jobsRef.current.delete(job.id);
      syncJobState();
    },
    [syncJobState],
  );

  const dismissJob = useCallback(
    (id: string) => {
      const job = jobsRef.current.get(id);
      if (!job || job.active) return;
      editorRef.current?.cancelUploadAnchor(id);
      finishJob(job);
    },
    [editorRef, finishJob],
  );

  const runJobRef = useRef<(id: string) => Promise<void>>(async () => undefined);
  const retryJob = useCallback((id: string) => void runJobRef.current(id), []);

  const descriptorFor = useCallback(
    (job: UploadJob, status: "uploading" | "failed") => {
      const completed = job.entries.filter((entry) => entry.attachment).length;
      return {
        id: job.id,
        status,
        completed,
        total: job.entries.length,
        message: t(status === "uploading" ? "editor.insert-menu.uploading-images" : "editor.insert-menu.image-upload-stopped", {
          completed,
          total: job.entries.length,
        }),
        retryLabel: t("editor.insert-menu.retry-image-upload"),
        // Partially-uploaded jobs keep what landed; a job with nothing uploaded is just cancelled.
        keepLabel: t(completed > 0 ? "editor.insert-menu.keep-as-attachments" : "common.cancel"),
        onRetry: status === "failed" ? () => retryJob(job.id) : undefined,
        onKeepAttachments: status === "failed" ? () => dismissJob(job.id) : undefined,
      };
    },
    [dismissJob, retryJob, t],
  );

  const runJob = useCallback(
    async (id: string) => {
      const job = jobsRef.current.get(id);
      if (!job || job.active || disposedRef.current) return;
      job.active = true;
      syncJobState();
      editorRef.current?.updateUploadAnchor(descriptorFor(job, "uploading"));

      let lastError: unknown;
      // Whether every file that failed did so for want of an answer, not by a refusal.
      let unanswered = true;
      for (const entry of job.entries) {
        if (entry.attachment) continue;
        try {
          entry.attachment = await uploadService.uploadFile(entry.localFile);
          if (disposedRef.current) return;
          appendAttachment(entry.attachment, entry.localFile.previewUrl);
          syncJobState();
          editorRef.current?.updateUploadAnchor(descriptorFor(job, "uploading"));
        } catch (error) {
          lastError = error;
          unanswered &&= isTransportFailure(error);
        }
      }

      job.active = false;
      if (disposedRef.current) return;

      // With no answer from the server the images are placed all the same. They stay in the
      // draft and upload with the memo, which waits in the outbox until the server is back.
      if (unanswered) {
        for (const entry of job.entries) entry.attachment ??= deferUpload(entry.localFile);
      }
      syncJobState();

      if (job.entries.some((entry) => !entry.attachment)) {
        editorRef.current?.updateUploadAnchor(descriptorFor(job, "failed"));
        showErrorToast(errorService.getErrorMessage(lastError) || t("editor.insert-menu.image-upload-failed"));
        return;
      }

      // A file that is not an image once uploaded stays in the attachment list.
      const markdown = job.representativeIndexes
        .map((index) => job.entries[index]!.attachment!)
        .filter((attachment) => isImage(attachment.type))
        .map(buildManagedAttachmentMarkdown)
        .join("\n\n");
      editorRef.current?.resolveUploadAnchor(job.id, markdown);
      finishJob(job);
    },
    [appendAttachment, deferUpload, descriptorFor, editorRef, finishJob, syncJobState, t],
  );
  runJobRef.current = runJob;

  const insertLocalImages = useCallback(
    (localFiles: LocalFile[], position?: EditorPosition | null) => {
      if (getState().ui.isLoading.saving) return;
      const editor = editorRef.current;
      const job = createJob(localFiles);
      if (!editor || !job) return;
      jobsRef.current.set(job.id, job);
      syncJobState();
      editor.createUploadAnchor(descriptorFor(job, "uploading"), position);
      void runJob(job.id);
    },
    [descriptorFor, editorRef, getState, runJob, syncJobState],
  );

  const insertRemoteImages = useCallback(
    (attachments: Attachment[]) => {
      if (getState().ui.isLoading.saving) return;
      const markdown = attachments.filter(canInlineAttachment).map(buildManagedAttachmentMarkdown).join("\n\n");
      editorRef.current?.insertMarkdown(markdown);
    },
    [editorRef, getState],
  );

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      jobsRef.current.clear();
    };
  }, []);

  return { insertLocalImages, insertRemoteImages, uploadingLocalFileURLs };
};
