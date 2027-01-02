import { isAllowedLinkUrl } from "@/lib/url-policy";

const TRUSTED_IFRAME_SRC_PATTERNS = [
  /^https:\/\/www\.youtube\.com\/embed\/[^?#]+(?:\?.*)?$/i,
  /^https:\/\/www\.youtube-nocookie\.com\/embed\/[^?#]+(?:\?.*)?$/i,
  /^https:\/\/player\.vimeo\.com\/video\/[^?#]+(?:\?.*)?$/i,
  /^https:\/\/player\.bilibili\.com\/player\.html(?:\?.*)?$/i,
  /^https:\/\/open\.spotify\.com\/embed\/[^?#]+(?:\?.*)?$/i,
  /^https:\/\/w\.soundcloud\.com\/player\/?(?:\?.*)?$/i,
  /^https:\/\/www\.loom\.com\/embed\/[^?#]+(?:\?.*)?$/i,
  /^https:\/\/www\.google\.com\/maps\/embed(?:\/[^?#]*)?(?:\?.*)?$/i,
  /^https:\/\/(?:app\.)?diagrams\.net\/(?:[^?#]+)?(?:\?.*)?$/i,
  /^https:\/\/(?:www\.)?draw\.io\/(?:[^?#]+)?(?:\?.*)?$/i,
];

export const isTrustedIframeSrc = (src: string): boolean => TRUSTED_IFRAME_SRC_PATTERNS.some((pattern) => pattern.test(src));

/**
 * The elements raw HTML in a memo may hold: GitHub's allowlist, less `picture` and
 * `source`, whose `srcset` the https-only `src` rule below does not cover, so every
 * remote image goes through `img`; plus `iframe`, for trusted embeds only.
 */
export const ALLOWED_TAGS = [
  "a",
  "b",
  "blockquote",
  "br",
  "code",
  "dd",
  "del",
  "details",
  "div",
  "dl",
  "dt",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "iframe",
  "img",
  "input",
  "ins",
  "kbd",
  "li",
  "mark",
  "ol",
  "p",
  "pre",
  "q",
  "rp",
  "rt",
  "ruby",
  "s",
  "samp",
  "section",
  "span",
  "strike",
  "strong",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "tt",
  "ul",
  "var",
];

/** Attributes every allowed element may carry, as on GitHub. */
const GLOBAL_ATTRIBUTES = [
  "abbr",
  "accept",
  "accept-charset",
  "accesskey",
  "action",
  "align",
  "alt",
  "axis",
  "border",
  "cellpadding",
  "cellspacing",
  "char",
  "charoff",
  "charset",
  "checked",
  "clear",
  "colspan",
  "color",
  "cols",
  "compact",
  "coords",
  "datetime",
  "dir",
  "enctype",
  "frame",
  "hspace",
  "headers",
  "height",
  "hreflang",
  "for",
  "id",
  "ismap",
  "itemprop",
  "label",
  "lang",
  "maxlength",
  "media",
  "method",
  "multiple",
  "name",
  "nohref",
  "noshade",
  "nowrap",
  "open",
  "prompt",
  "readonly",
  "rev",
  "rowspan",
  "rows",
  "rules",
  "scope",
  "selected",
  "shape",
  "size",
  "span",
  "start",
  "summary",
  "tabindex",
  "title",
  "usemap",
  "valign",
  "value",
  "width",
];

const ARIA_LABELS = ["aria-describedby", "aria-label", "aria-labelledby"];

/** Attributes allowed on one element beyond the global ones. */
const ELEMENT_ATTRIBUTES: Record<string, readonly string[]> = {
  a: [...ARIA_LABELS, "data-footnote-backref", "data-footnote-ref", "class", "href"],
  blockquote: ["cite"],
  code: ["class"],
  del: ["cite"],
  div: ["itemscope", "itemtype", "style"],
  dl: ARIA_LABELS,
  h2: ["class"],
  iframe: ["src", "width", "height", "frameborder", "allowfullscreen", "allow", "title", "referrerpolicy", "loading"],
  img: [...ARIA_LABELS, "longdesc", "src"],
  input: ["disabled", "type", "checked"],
  ins: ["cite"],
  li: ["class"],
  ol: [...ARIA_LABELS, "class"],
  q: ["cite"],
  section: ["data-footnotes", "class"],
  span: ["class"],
  summary: ARIA_LABELS,
  table: ARIA_LABELS,
  ul: [...ARIA_LABELS, "class"],
};

/** Attribute prefixes allowed on one element: tag and mention spans carry their data. */
const ELEMENT_ATTRIBUTE_PREFIXES: Record<string, readonly string[]> = {
  span: ["aria-", "data-"],
};

/** The class names an element may carry; others are dropped from its `class`. Includes the math and tag/mention classes the previous renderer emitted. */
const CLASS_NAMES: Record<string, readonly (string | RegExp)[]> = {
  a: ["data-footnote-backref"],
  code: [/^language-./, "math-inline", "math-display"],
  h2: ["sr-only"],
  li: ["task-list-item"],
  ol: ["contains-task-list"],
  section: ["footnotes"],
  span: ["mention", "tag"],
  ul: ["contains-task-list"],
};

/**
 * The URL schemes an attribute may use; a relative URL is always allowed. `href` follows
 * memos' link policy (`isAllowedLinkUrl`) instead of a fixed list, since a custom scheme
 * hands off to another app as `mailto:` does. Sources load over https only.
 */
const URL_PROTOCOLS: Record<string, readonly string[]> = {
  cite: ["http", "https"],
  longdesc: ["http", "https"],
  src: ["https"],
};

/** Every attribute name some element may carry, for the sanitizer's own first pass. */
export const ALLOWED_ATTRIBUTES = [...new Set([...GLOBAL_ATTRIBUTES, ...Object.values(ELEMENT_ATTRIBUTES).flat()])];

/** Whether a URL is relative, or uses one of `protocols`: a colon after the first `/`, `?` or `#` is not a scheme. */
const hasAllowedProtocol = (url: string, protocols: readonly string[]): boolean => {
  const colon = url.indexOf(":");
  const end = [url.indexOf("/"), url.indexOf("?"), url.indexOf("#")].filter((index) => index !== -1);
  if (colon === -1 || end.some((index) => colon > index)) return true;
  return protocols.includes(url.slice(0, colon).toLowerCase());
};

/** The sixteen basic CSS color names a tile may use besides hex, `rgb()` and `hsl()`. */
const TILE_COLOR_NAMES: Record<string, readonly [number, number, number]> = {
  aqua: [0, 255, 255],
  black: [0, 0, 0],
  blue: [0, 0, 255],
  fuchsia: [255, 0, 255],
  gray: [128, 128, 128],
  green: [0, 128, 0],
  lime: [0, 255, 0],
  maroon: [128, 0, 0],
  navy: [0, 0, 128],
  olive: [128, 128, 0],
  purple: [128, 0, 128],
  red: [255, 0, 0],
  silver: [192, 192, 192],
  teal: [0, 128, 128],
  white: [255, 255, 255],
  yellow: [255, 255, 0],
};

/** The largest padding and corner radius a tile may have, by unit, so it cannot push a memo's layout around. */
const TILE_PADDING_LIMITS: Record<string, number> = { px: 32, em: 2, rem: 2 };
const TILE_RADIUS_LIMITS: Record<string, number> = { px: 24, em: 1.5, rem: 1.5, "%": 50 };

type TileColor = readonly [red: number, green: number, blue: number, alpha: number];

/** A number, or a percentage of `whole`, from one argument of a color function. */
const colorArgument = (argument: string, whole: number): number | null => {
  const match = /^(\d{1,4}(?:\.\d{1,4})?|\.\d{1,4})(%?)$/.exec(argument);
  if (!match) return null;
  return match[2] ? (Number(match[1]) / 100) * whole : Number(match[1]);
};

const hslToRgb = (hue: number, saturation: number, lightness: number): [number, number, number] => {
  const chroma = saturation * Math.min(lightness, 1 - lightness);
  const channel = (offset: number): number => {
    const position = (offset + hue / 30) % 12;
    return Math.round(255 * (lightness - chroma * Math.max(-1, Math.min(position - 3, 9 - position, 1))));
  };
  return [channel(0), channel(8), channel(4)];
};

/** A plain color: a basic name, hex, `rgb()` or `hsl()`. Anything that can name a URL, a variable or another value is refused. */
const parseTileColor = (value: string): TileColor | null => {
  const color = value.trim().toLowerCase();
  if (color === "transparent") return [0, 0, 0, 0];
  const named = TILE_COLOR_NAMES[color];
  if (named) return [...named, 1];
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(color)?.[1];
  if (hex) {
    const digits = hex.length <= 4 ? [...hex].map((digit) => digit + digit) : (hex.match(/../g) ?? []);
    const [red, green, blue, alpha = 255] = digits.map((digit) => Number.parseInt(digit, 16));
    return [red, green, blue, Math.round((alpha / 255) * 1000) / 1000];
  }
  const call = /^(rgb|hsl)a?\(([^()]{1,60})\)$/.exec(color);
  if (!call) return null;
  const parts = call[2]
    .trim()
    .split(/\s*[,/]\s*|\s+/)
    .filter(Boolean);
  if (parts.length !== 3 && parts.length !== 4) return null;
  const alpha = parts[3] === undefined ? 1 : colorArgument(parts[3], 1);
  if (alpha === null) return null;
  const opacity = Math.round(Math.min(alpha, 1) * 1000) / 1000;
  if (call[1] === "rgb") {
    const channels = parts.slice(0, 3).map((part) => colorArgument(part, 255));
    if (channels.some((channel) => channel === null)) return null;
    const [red, green, blue] = channels.map((channel) => Math.round(Math.min(channel ?? 0, 255)));
    return [red, green, blue, opacity];
  }
  const hue = colorArgument(parts[0].replace(/deg$/, ""), 360);
  const saturation = parts[1].endsWith("%") ? colorArgument(parts[1], 1) : null;
  const lightness = parts[2].endsWith("%") ? colorArgument(parts[2], 1) : null;
  if (hue === null || saturation === null || lightness === null) return null;
  return [...hslToRgb(hue % 360, Math.min(saturation, 1), Math.min(lightness, 1)), opacity];
};

/** One to four lengths, each held to the limit for its unit; null when any part is not a plain length. */
const parseTileLengths = (value: string, limits: Record<string, number>): string | null => {
  const parts = value.trim().split(/\s+/);
  if (parts.length > 4) return null;
  const lengths: string[] = [];
  for (const part of parts) {
    const match = /^(\d{1,4}(?:\.\d{1,3})?|\.\d{1,3})(px|em|rem|%)?$/.exec(part.toLowerCase());
    if (!match) return null;
    const amount = Number(match[1]);
    const unit = match[2] ?? (amount === 0 ? "px" : "");
    if (limits[unit] === undefined) return null;
    lengths.push(`${Math.min(amount, limits[unit])}${unit}`);
  }
  return lengths.join(" ");
};

/** WCAG relative luminance of an sRGB color, 0 (black) to 1 (white). */
const relativeLuminance = (red: number, green: number, blue: number): number => {
  const [r, g, b] = [red, green, blue].map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export interface TileStyle {
  /** The style to render: written here from the parsed values, never the author's text. */
  style: string;
  /** Whether an opaque background is light or dark, so the text on it can be given contrast; null without one. */
  tone: "light" | "dark" | null;
}

/**
 * The style a `div` in a memo may carry, which makes it a tile: a background color, padding
 * and a corner radius, so that a picture made for one background (a logo with dark lettering)
 * can sit on its own in every theme. Every other declaration is dropped, and what is kept is
 * rebuilt from the parsed numbers: no `position`, no `url()`, no variable gets through. Null
 * when nothing is kept.
 */
export const parseTileStyle = (value: string): TileStyle | null => {
  let color: TileColor | null = null;
  let padding: string | null = null;
  let radius: string | null = null;
  for (const declaration of value.split(";")) {
    const colon = declaration.indexOf(":");
    if (colon === -1) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const propertyValue = declaration.slice(colon + 1);
    if (property === "background-color" || property === "background") color = parseTileColor(propertyValue) ?? color;
    else if (property === "padding") padding = parseTileLengths(propertyValue, TILE_PADDING_LIMITS) ?? padding;
    else if (property === "border-radius") radius = parseTileLengths(propertyValue, TILE_RADIUS_LIMITS) ?? radius;
  }
  const declarations: string[] = [];
  if (color) {
    const [red, green, blue, alpha] = color;
    declarations.push(`background-color: ${alpha === 1 ? `rgb(${red}, ${green}, ${blue})` : `rgba(${red}, ${green}, ${blue}, ${alpha})`}`);
  }
  if (padding) declarations.push(`padding: ${padding}`);
  if (radius) declarations.push(`border-radius: ${radius}`);
  if (!declarations.length) return null;
  // Dark text has the better contrast on any background lighter than this.
  const tone = color && color[3] === 1 ? (relativeLuminance(color[0], color[1], color[2]) > 0.179 ? "light" : "dark") : null;
  return { style: declarations.join("; "), tone };
};

/**
 * What of an attribute raw HTML in a memo may keep on element `tag`: its value, the class
 * names allowed there, or null to drop it. Event handlers are never allowed, and a style
 * only on a `div`, as the tile `parseTileStyle` describes.
 */
export const allowedAttributeValue = (tag: string, name: string, value: string): string | null => {
  const allowed =
    GLOBAL_ATTRIBUTES.includes(name) ||
    ELEMENT_ATTRIBUTES[tag]?.includes(name) ||
    ELEMENT_ATTRIBUTE_PREFIXES[tag]?.some((prefix) => name.startsWith(prefix));
  if (!allowed) return null;
  if (name === "style") return parseTileStyle(value)?.style ?? null;
  if (name === "class") {
    const patterns = CLASS_NAMES[tag] ?? [];
    const names = value
      .split(/\s+/)
      .filter((token) => patterns.some((pattern) => (typeof pattern === "string" ? pattern === token : pattern.test(token))));
    return names.length ? names.join(" ") : null;
  }
  if (tag === "iframe" && name === "src") return isTrustedIframeSrc(value) ? value : null;
  if (name === "href") return isAllowedLinkUrl(value) ? value : null;
  const protocols = URL_PROTOCOLS[name];
  return protocols && !hasAllowedProtocol(value.trim(), protocols) ? null : value;
};
