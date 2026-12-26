import DOMPurify from "dompurify";
import { ALLOWED_ATTRIBUTES, ALLOWED_TAGS, allowedAttributeValue, isTrustedIframeSrc, parseTileStyle } from "@/lib/html-sanitize-schema";
import { markdownStyles } from "@/lib/markdownStyles";
import { cn } from "@/lib/utils";

const BILIBILI_PLAYER_SRC = /^https:\/\/player\.bilibili\.com\/player\.html(?:\?|$)/i;

/**
 * Normalizes every `src` to a lowercase `https:` URL before sanitization, so the trusted
 * iframe hosts match it. A scheme-relative `//host/…` would otherwise count as a relative
 * URL, which an HTTP deployment would load over plain HTTP. Bilibili's share dialog emits a
 * scheme-relative iframe, and its player starts playing on load unless the URL says
 * `autoplay=0`. The tree is not in the page yet, so nothing loads before the sanitizer runs.
 */
const normalizeSources = (root: ParentNode): void => {
  for (const element of Array.from(root.querySelectorAll("[src]"))) {
    const trimmed = element.getAttribute("src")!.trim();
    let normalized = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed.replace(/^https:/i, "https:");
    if (element.localName === "iframe" && BILIBILI_PLAYER_SRC.test(normalized)) {
      const url = new URL(normalized);
      if (!url.searchParams.has("autoplay")) url.searchParams.set("autoplay", "0");
      normalized = url.href;
    }
    element.setAttribute("src", normalized);
  }
};

/** A `div` that kept a style is a tile (`parseTileStyle`): the sanitizer leaves a style on nothing else. */
const TILE = "div[style]";

/** Memo-view styling and safe defaults for the few elements that need them; false tells the editor to show source. */
const finishElement = (element: Element): boolean => {
  switch (element.localName) {
    case "a":
      if (!element.getAttribute("href")?.startsWith("#")) {
        element.setAttribute("target", "_blank");
        element.setAttribute("rel", "noopener noreferrer");
      }
      element.className = cn(markdownStyles.link, element.className);
      break;
    case "img":
      element.setAttribute("loading", "lazy");
      element.setAttribute("decoding", "async");
      element.setAttribute("referrerpolicy", "no-referrer");
      // A tile's padding is the space around its picture, and the tile has the rounded corners.
      element.className = cn(element.closest(TILE) ? "max-w-full" : markdownStyles.image, element.className);
      break;
    case "div": {
      const tile = parseTileStyle(element.getAttribute("style") ?? "");
      if (!tile) break;
      // A tile is as wide as what it holds. Its color is the same in every theme, so the text on an
      // opaque one takes the tokens of the theme its background belongs to and stays readable.
      element.className = cn("w-fit max-w-full", tile.tone && "text-mu-text", element.className);
      if (tile.tone) element.setAttribute("data-theme", tile.tone);
      break;
    }
    case "iframe":
      if (!isTrustedIframeSrc(element.getAttribute("src") ?? "")) return false;
      // Share snippets without a size (Bilibili's) would otherwise render at the browser's 300×150.
      element.className = cn(
        "max-w-full rounded-mu-lg border border-mu-line",
        !element.hasAttribute("width") && !element.hasAttribute("height") && "w-full aspect-video",
        element.className,
      );
      break;
    case "details":
      element.className = cn("my-0 mb-2", element.className);
      break;
    case "summary":
      element.className = cn("cursor-pointer", element.className);
      break;
    case "input":
      element.setAttribute("type", "checkbox");
      element.setAttribute("disabled", "");
      break;
  }
  return true;
};

const purify = DOMPurify(window);
purify.addHook("uponSanitizeAttribute", (node, data) => {
  const value = allowedAttributeValue(node.localName, data.attrName, data.attrValue);
  if (value === null) data.keepAttr = false;
  else data.attrValue = value;
});

/**
 * Return null to let the editor show the original HTML block or inline run when
 * sanitizing would discard its contents. Serializing the parsed DOM would add
 * missing end tags and rewrite the author's attributes. Ordinary wrappers such
 * as picture still go through DOMPurify so their allowed children survive.
 */
export function sanitizeMemoHtml(tree: DocumentFragment): DocumentFragment | null {
  // A lone closing tag can leave an empty fragment after browser parsing.
  if (!tree.hasChildNodes()) return null;
  if (tree.querySelector("embed, math, noembed, noframes, noscript, object, plaintext, script, style, svg, template, xmp")) return null;
  normalizeSources(tree);
  // DOMPurify sanitizes an element in place, not a fragment, so the tree goes into one for the pass.
  const root = (tree.ownerDocument ?? document).createElement("div");
  root.append(tree);
  // Unknown schemes reach `allowedAttributeValue`, which holds memos' URL policy and refuses
  // the script-capable ones, so a custom URI such as `obsidian://` keeps its `href`.
  purify.sanitize(root, { ALLOWED_TAGS, ALLOWED_ATTR: ALLOWED_ATTRIBUTES, IN_PLACE: true, ALLOW_UNKNOWN_PROTOCOLS: true });
  for (const element of Array.from(root.querySelectorAll("*"))) {
    if (!finishElement(element)) return null;
  }
  tree.append(...root.childNodes);
  return tree;
}
