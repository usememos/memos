import { afterEach, describe, expect, it } from "vitest";
import { retryFailedImages } from "@/hooks/useImageRetryOnReconnect";

/** An image as the browser reports it after loading, or after failing to. */
const image = (src: string, state: { complete: boolean; naturalWidth: number }) => {
  const element = document.createElement("img");
  element.setAttribute("src", src);
  Object.defineProperty(element, "complete", { value: state.complete });
  Object.defineProperty(element, "naturalWidth", { value: state.naturalWidth });
  let assignments = 0;
  Object.defineProperty(element, "src", {
    get: () => src,
    set: () => {
      assignments++;
    },
  });
  document.body.appendChild(element);
  return { element, reloads: () => assignments };
};

describe("retrying failed attachment images", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("loads again an attachment image that failed, and nothing else", () => {
    const failed = image("/file/attachments/abc/photo.png?thumbnail=true", { complete: true, naturalWidth: 0 });
    const loaded = image("/file/attachments/def/photo.png", { complete: true, naturalWidth: 320 });
    const loading = image("/file/attachments/ghi/photo.png", { complete: false, naturalWidth: 0 });
    const external = image("https://example.com/picture.png", { complete: true, naturalWidth: 0 });
    const appAsset = image("/logo.webp", { complete: true, naturalWidth: 0 });

    expect(retryFailedImages()).toBe(1);

    expect(failed.reloads()).toBe(1);
    expect(loaded.reloads()).toBe(0);
    expect(loading.reloads()).toBe(0);
    expect(external.reloads()).toBe(0);
    expect(appAsset.reloads()).toBe(0);
  });
});
