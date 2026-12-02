import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { attachmentServiceClient } from "@/connect";
import { uploadWithSpec } from "@/lib/attachment-upload";
import type { Attachment, UploadAttachmentSpec } from "@/types/proto/api/attachment_service_pb";
import { AttachmentSchema, MotionMediaSchema, UploadAttachmentSpecSchema } from "@/types/proto/api/attachment_service_pb";
import type { LocalFile } from "../types/attachment";

// The server allows eight unfinished uploads per user; stay well under it.
const MAX_CONCURRENT_UPLOADS = 4;

interface UploadFileOptions {
  signal?: AbortSignal;
  editSessionId?: string;
}

/**
 * What an upload starts with: the file's name, type and metadata. `attachmentId` names the
 * attachment ahead of time, so an upload repeated after a lost reply is recognised by the
 * server instead of creating a second file.
 */
export async function buildUploadSpec(localFile: LocalFile, attachmentId = localFile.attachmentId ?? ""): Promise<UploadAttachmentSpec> {
  const { file, motionMedia } = localFile;
  const mediaMetadata = await localFile.mediaMetadata;
  return create(UploadAttachmentSpecSchema, {
    attachment: create(AttachmentSchema, {
      filename: file.name,
      type: file.type,
      motionMedia: motionMedia ? create(MotionMediaSchema, motionMedia) : undefined,
      mediaMetadata,
    }),
    attachmentId,
    totalSize: BigInt(file.size),
    replaceAttachment: localFile.replaces ?? "",
  });
}

export const uploadService = {
  async uploadFile(localFile: LocalFile, { signal, editSessionId }: UploadFileOptions = {}): Promise<Attachment> {
    const spec = await buildUploadSpec(localFile);
    if (spec.replaceAttachment && editSessionId) spec.editSessionId = editSessionId;
    try {
      return await uploadWithSpec(spec, localFile.file, signal);
    } catch (error) {
      // A file with a chosen ID that the server already has: an earlier upload finished and
      // only its answer was lost. That attachment is the result.
      if (spec.attachmentId && ConnectError.from(error).code === Code.AlreadyExists) {
        return attachmentServiceClient.getAttachment({ name: `attachments/${spec.attachmentId}` }, { signal });
      }
      throw error;
    }
  },

  /**
   * Uploads the files in parallel and returns their attachments in input order.
   * onUploaded runs as each file finishes, so a caller can keep the files that
   * did upload when another upload, or a later step, fails.
   */
  async uploadFiles(
    localFiles: LocalFile[],
    onUploaded?: (localFile: LocalFile, attachment: Attachment) => void,
    editSessionId?: string,
  ): Promise<Attachment[]> {
    const attachments: Attachment[] = new Array(localFiles.length);
    let next = 0;
    const worker = async () => {
      for (let index = next++; index < localFiles.length; index = next++) {
        attachments[index] = await this.uploadFile(localFiles[index], { editSessionId });
        onUploaded?.(localFiles[index], attachments[index]);
      }
    };
    const results = await Promise.allSettled(Array.from({ length: Math.min(MAX_CONCURRENT_UPLOADS, localFiles.length) }, worker));
    const failed = results.find((entry) => entry.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    return attachments;
  },
};
