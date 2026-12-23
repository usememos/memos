import { Code, ConnectError } from "@connectrpc/connect";
import { attachmentServiceClient } from "@/connect";
import type { Attachment, UploadAttachmentRequest, UploadAttachmentSpec } from "@/types/proto/api/attachment_service_pb";

const DEFAULT_CHUNK_SIZE = 2 * 1024 * 1024;

/** Uploads `file` in chunks under an already built spec. Always starts from the first byte. */
export async function uploadWithSpec(spec: UploadAttachmentSpec, file: Blob, signal?: AbortSignal): Promise<Attachment> {
  // The spec call carries no data so that retrying it after a lost response
  // can at worst orphan an upload, never create a duplicate attachment.
  const initial = await attachmentServiceClient.uploadAttachment({ upload: { case: "spec", value: spec } }, { signal });
  if (!initial.uploadId || initial.committedSize !== 0n || initial.maxChunkSize <= 0) {
    throw new Error("Invalid upload initialization response");
  }
  const chunkSize = Math.min(initial.maxChunkSize, DEFAULT_CHUNK_SIZE);
  for (let offset = 0; ; ) {
    signal?.throwIfAborted();
    const end = Math.min(offset + chunkSize, file.size);
    const request: Pick<UploadAttachmentRequest, "upload" | "writeOffset" | "data" | "finishWrite"> = {
      upload: { case: "uploadId", value: initial.uploadId },
      writeOffset: BigInt(offset),
      data: new Uint8Array(await file.slice(offset, end).arrayBuffer()),
      finishWrite: end === file.size,
    };
    // Retrying the identical last write is safe even if its response was lost
    // after the server finalized the attachment.
    let response;
    for (let attempt = 0; ; attempt++) {
      try {
        response = await attachmentServiceClient.uploadAttachment(request, { signal });
        break;
      } catch (error) {
        if (signal?.aborted || ConnectError.from(error).code !== Code.Unavailable || attempt >= 2) throw error;
      }
    }
    if (response.committedSize !== BigInt(end)) {
      throw new Error("Unexpected upload offset");
    }
    if (request.finishWrite) {
      if (!response.attachment) throw new Error("Upload completed without an attachment");
      return response.attachment;
    }
    offset = end;
  }
}
