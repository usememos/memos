import { useEffect } from "react";
import { onReachable } from "@/lib/offline/reachability";

/**
 * Loads again every attachment image that failed to load. A browser never retries a failed
 * image by itself, so pictures requested while the server was away would stay broken after
 * it is back. Only this instance's own files are touched; an external image is left alone.
 */
export function retryFailedImages(root: ParentNode = document): number {
  let retried = 0;
  for (const image of root.querySelectorAll<HTMLImageElement>("img")) {
    if (!image.complete || image.naturalWidth > 0) continue;
    const source = image.getAttribute("src");
    if (!source) continue;
    let url: URL;
    try {
      url = new URL(source, window.location.origin);
    } catch {
      continue;
    }
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/file/")) continue;
    // Assigning the same address starts the request again.
    image.src = source;
    retried++;
  }
  return retried;
}

/** Retries failed attachment images whenever the server becomes reachable again. Mounted once, at the root. */
export function useImageRetryOnReconnect() {
  useEffect(() => onReachable(() => void retryFailedImages()), []);
}
