import { getPendingFileUrl } from "@/lib/offline/pending-files";
import { Attachment, MotionMediaFamily, MotionMediaRole } from "@/types/proto/api/attachment_service_pb";

// "." and ".." as the last path segment are removed by URL normalization, so
// legacy filenames with those names use the UID-only file route instead.
const attachmentPath = (attachment: Attachment) => {
  if (attachment.filename === "." || attachment.filename === "..") {
    return `/file/${attachment.name}`;
  }
  return `/file/${attachment.name}/${encodeURIComponent(attachment.filename)}`;
};

export const getAttachmentUrl = (attachment: Attachment) => {
  if (attachment.externalLink) {
    return attachment.externalLink;
  }
  // A file of an unsent memo has its final name but is not on the server yet: show the local bytes.
  const pending = getPendingFileUrl(attachment.name);
  if (pending) {
    return pending;
  }

  return `${window.location.origin}${attachmentPath(attachment)}`;
};

/**
 * Downloads an attachment's original file (never the thumbnail) with the session's
 * credentials. Rejects when the server refuses it.
 */
export const fetchAttachmentFile = async (attachment: Attachment, options?: Pick<RequestInit, "signal" | "cache">): Promise<Response> => {
  const url = getAttachmentUrl(attachment);
  const local = new URL(url, window.location.origin).origin === window.location.origin;
  const headers = options?.cache === "no-store" && local ? { "Cache-Control": "no-store" } : undefined;
  const response = await fetch(url, { ...options, headers, credentials: "same-origin" });
  if (!response.ok) throw new Error(`Failed to download ${attachment.filename} (${response.status})`);
  return response;
};

// Appends a thumbnail or motion selector only to share-mode links; other external links fall back to the server-managed attachment URL.
const withShareTokenParam = (externalLink: string | undefined, key: string): string | undefined => {
  if (!externalLink) {
    return undefined;
  }
  const url = new URL(externalLink, window.location.origin);
  if (!url.searchParams.has("share_token")) {
    return undefined;
  }
  url.searchParams.set(key, "true");
  return url.toString();
};

export const getAttachmentThumbnailUrl = (attachment: Attachment) => {
  const shareUrl = withShareTokenParam(attachment.externalLink, "thumbnail");
  if (shareUrl) {
    return shareUrl;
  }
  const pending = getPendingFileUrl(attachment.name);
  if (pending) {
    return pending;
  }

  return `${window.location.origin}${attachmentPath(attachment)}?thumbnail=true`;
};

export const getAttachmentMotionClipUrl = (attachment: Attachment) => {
  const shareUrl = withShareTokenParam(attachment.externalLink, "motion");
  if (shareUrl) {
    return shareUrl;
  }
  const pending = getPendingFileUrl(attachment.name);
  if (pending) {
    return pending;
  }

  return `${window.location.origin}${attachmentPath(attachment)}?motion=true`;
};

export const getAttachmentType = (attachment: Attachment) => {
  if (isImage(attachment.type)) {
    return "image/*";
  } else if (attachment.type.startsWith("video")) {
    return "video/*";
  } else if (attachment.type.startsWith("audio") && !isMidiFile(attachment.type)) {
    return "audio/*";
  } else if (attachment.type.startsWith("text")) {
    return "text/*";
  } else if (attachment.type.startsWith("application/epub+zip")) {
    return "application/epub+zip";
  } else if (attachment.type.startsWith("application/pdf")) {
    return "application/pdf";
  } else if (attachment.type.includes("word")) {
    return "application/msword";
  } else if (attachment.type.includes("excel")) {
    return "application/msexcel";
  } else if (attachment.type.startsWith("application/zip")) {
    return "application/zip";
  } else if (attachment.type.startsWith("application/x-java-archive")) {
    return "application/x-java-archive";
  } else {
    return "application/octet-stream";
  }
};

// isImage returns true if the given mime type is an image.
export const isImage = (t: string) => {
  // Don't show PSDs and TIFFs as images.
  return t.startsWith("image/") && !isPSD(t) && !isTIFF(t);
};

// isTIFF returns true for a type most browsers cannot show. The server stores a one-page TIFF as
// a JPEG, so an attachment of this type has more pages or could not be converted.
export const isTIFF = (t: string) => t === "image/tiff";

// isMidiFile returns true if the given mime type is a MIDI file.
export const isMidiFile = (mimeType: string): boolean => {
  return mimeType === "audio/midi" || mimeType === "audio/mid" || mimeType === "audio/x-midi" || mimeType === "application/x-midi";
};

const isPSD = (t: string) => {
  return t === "image/vnd.adobe.photoshop" || t === "image/x-photoshop" || t === "image/photoshop";
};

export const getAttachmentMotionGroupId = (attachment: Attachment): string | undefined => {
  return attachment.motionMedia?.groupId || undefined;
};

export const isAppleLivePhotoStill = (attachment: Attachment): boolean =>
  attachment.motionMedia?.family === MotionMediaFamily.APPLE_LIVE_PHOTO && attachment.motionMedia.role === MotionMediaRole.STILL;

export const isAppleLivePhotoVideo = (attachment: Attachment): boolean =>
  attachment.motionMedia?.family === MotionMediaFamily.APPLE_LIVE_PHOTO && attachment.motionMedia.role === MotionMediaRole.VIDEO;

export const isAndroidMotionContainer = (attachment: Attachment): boolean =>
  attachment.motionMedia?.family === MotionMediaFamily.ANDROID_MOTION_PHOTO &&
  attachment.motionMedia.role === MotionMediaRole.CONTAINER &&
  attachment.motionMedia.hasEmbeddedVideo;

export const isMotionAttachment = (attachment: Attachment): boolean =>
  isAppleLivePhotoStill(attachment) || isAppleLivePhotoVideo(attachment) || isAndroidMotionContainer(attachment);
