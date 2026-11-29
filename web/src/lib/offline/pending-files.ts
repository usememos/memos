/**
 * The local bytes of attachments that belong to an unsent memo, as object URLs. Such an
 * attachment has its final name (`attachments/<id>`) before it has uploaded, so anything
 * that builds an attachment URL asks here first and shows the file from the browser.
 */
const urls = new Map<string, string>();

/**
 * How long a local URL stays loadable after it stops being handed out. Views memoize the
 * URLs they computed, so an image may still point at the local copy for a moment after the
 * server has the file; revoking at once would break it.
 */
const REVOKE_DELAY_MS = 60_000;

/** The local URL of an attachment that has not uploaded yet, or undefined for any other. */
export const getPendingFileUrl = (attachmentName: string): string | undefined => urls.get(attachmentName);

export function setPendingFile(attachmentName: string, blob: Blob) {
  releasePendingFile(attachmentName);
  try {
    urls.set(attachmentName, URL.createObjectURL(blob));
  } catch {
    // No object URLs here: the file shows as broken until it has uploaded, and still sends.
  }
}

/**
 * Stops handing out the local URL, so every URL built from now on is the server's. The
 * bytes behind it are let go a little later, for the views still showing it.
 */
export function releasePendingFile(attachmentName: string) {
  const url = urls.get(attachmentName);
  if (!url) return;
  urls.delete(attachmentName);
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Nothing to release.
    }
  }, REVOKE_DELAY_MS);
}

export function releaseAllPendingFiles() {
  for (const name of [...urls.keys()]) releasePendingFile(name);
}
