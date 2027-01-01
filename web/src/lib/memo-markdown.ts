import {
  type Extension,
  footnotes,
  type Labels,
  math,
  mentions,
  type ResolveUrl,
  type SanitizeHtml,
  type SyntaxView,
  type TagsOptions,
  type Theme,
  tags,
} from "@usememos/editor";
import { highlightLoadedCode, loadHighlighter, onHighlighterRecovery } from "@/lib/code-highlight";
import { colorToHex } from "@/lib/color";
import { headingClasses, markdownStyles, mentionStyles, tagStyles } from "@/lib/markdownStyles";
import { checkReachability, getReachability, onReachable } from "@/lib/offline/reachability";
import { findTagMetadata } from "@/lib/tag";
import { isAllowedLinkUrl } from "@/lib/url-policy";
import { cn } from "@/lib/utils";
import type { Attachment } from "@/types/proto/api/attachment_service_pb";
import type { UserSetting_TagsSetting } from "@/types/proto/api/user_service_pb";
import type { useTranslate } from "@/utils/i18n";
import { resolveManagedAttachmentImageSource } from "@/utils/managed-attachment";

type KatexModule = typeof import("katex").default;

let katexModule: KatexModule | null = null;
let katexPromise: Promise<KatexModule> | null = null;

/** Loads KaTeX and its stylesheet once. */
const loadKatex = (): Promise<KatexModule> => {
  katexPromise ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")])
    .then(([module]) => {
      katexModule = module.default;
      refreshFailedViews("math");
      return katexModule;
    })
    .catch((error) => {
      // Vite's CSS preload helper leaves failed stylesheet links in <head> and skips them on retry.
      if (typeof document !== "undefined") {
        for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
          if (!link.sheet && /(?:^|\/)katex[^/]*\.css(?:[?#]|$)/i.test(link.href)) link.remove();
        }
      }
      katexPromise = null;
      noteViewFailure("math");
      throw error;
    });
  return katexPromise;
};

/** Renders TeX with KaTeX, loading it the first time; the editor shows the source meanwhile. */
const renderMath = (tex: string, element: HTMLElement, { displayMode }: { readonly displayMode: boolean }) => {
  const render = (katex: KatexModule) => katex.render(tex, element, { displayMode, throwOnError: false, strict: false });
  if (katexModule) return render(katexModule);
  return loadKatex().then(render);
};

/** Editors whose code or on-demand views need refreshing once a renderer recovers. */
const highlightedEditors = new Set<import("@usememos/editor").Editor>();
const failedViewSyntaxes = new Set<"html" | "math">();
const refreshFailedViews = (syntax?: "html" | "math") => {
  const syntaxes = syntax ? (failedViewSyntaxes.delete(syntax) ? [syntax] : []) : [...failedViewSyntaxes];
  if (!syntax) failedViewSyntaxes.clear();
  for (const target of syntaxes) highlightedEditors.forEach((editor) => editor.refreshViews(target));
};
const noteViewFailure = (syntax: "html" | "math") => {
  failedViewSyntaxes.add(syntax);
  if (getReachability() === "online") void checkReachability();
};
/** Languages loading now, so each load redecorates the editors once, however many blocks wait for it. */
const loadingLanguages = new Map<string, Promise<unknown>>();
onHighlighterRecovery(() => {
  loadingLanguages.clear();
  highlightedEditors.forEach((editor) => editor.redecorate());
});
onReachable(() => refreshFailedViews());

/**
 * Token-based syntax highlighting for code blocks, while editing and when read-only.
 * A language loads the first time it is needed; the editors then highlight again.
 */
const codeHighlight = (): Extension => ({
  name: "codeHighlight",
  onCreate: ({ editor }) => {
    highlightedEditors.add(editor);
    return () => highlightedEditors.delete(editor);
  },
  codeDecorations: ({ text, language }) => {
    if (!language.trim() || !text) return [];
    const ranges = highlightLoadedCode(text, language);
    if (ranges === undefined) {
      const key = language.trim().toLowerCase();
      if (!loadingLanguages.has(key)) {
        const pending = loadHighlighter(language).then(
          (loaded) => {
            if (loadingLanguages.get(key) === pending) loadingLanguages.delete(key);
            if (loaded) highlightedEditors.forEach((editor) => editor.redecorate());
          },
          () => {
            if (loadingLanguages.get(key) === pending) loadingLanguages.delete(key);
          },
        );
        loadingLanguages.set(key, pending);
      }
      return [];
    }
    return ranges;
  },
});

/**
 * Mermaid diagrams for ```mermaid code blocks, drawn by Pele: the diagram types load on
 * first use, the SVG takes its colors from the `.pele` variables in index.css, so a new
 * color scheme needs no redraw, and the layout adapts to the memo's width. The code
 * shows until the diagram is drawn, and stays if it fails. The view's element is not
 * in the page while it is drawn, so the font and the width are the editor root's.
 */
const renderDiagram: SyntaxView = (source, element, _kind, { editor }) => {
  const pre = document.createElement("pre");
  pre.textContent = source;
  element.appendChild(pre);
  return (async () => {
    const { PeleError, renderAsync } = await import("pele/lazy");
    await document.fonts?.ready;
    const style = getComputedStyle(editor.root);
    try {
      const { svg } = await renderAsync(source, {
        fontFamily: style.fontFamily || "sans-serif",
        fontFamilyMono: style.getPropertyValue("--font-mono").trim() || "monospace",
        maxWidth: editor.root.clientWidth || undefined,
        // A memo column is narrow; the diagram shrinks to fit, but keeps the direction its author wrote.
        autoDirection: false,
        idPrefix: `diagram-${Math.random().toString(36).slice(2)}`,
      });
      element.innerHTML = svg;
    } catch (error) {
      if (!(error instanceof PeleError)) throw error;
      return false;
    }
  })();
};

type HtmlSanitizer = typeof import("@/lib/sanitized-html").sanitizeMemoHtml;
let htmlSanitizer: HtmlSanitizer | null = null;
let htmlSanitizerPromise: Promise<HtmlSanitizer> | null = null;

/** Raw HTML (`<details>`, `<kbd>`, trusted embeds) through memos' sanitizer, loaded the first time it is needed. */
export const memoSanitizeHtml: SanitizeHtml = (tree) => {
  if (htmlSanitizer) return htmlSanitizer(tree);
  htmlSanitizerPromise ??= import("@/lib/sanitized-html")
    .then((module) => {
      htmlSanitizer = module.sanitizeMemoHtml;
      refreshFailedViews("html");
      return htmlSanitizer;
    })
    .catch((error) => {
      htmlSanitizerPromise = null;
      noteViewFailure("html");
      throw error;
    });
  return htmlSanitizerPromise.then((sanitize) => sanitize(tree));
};

/** A tag's custom color from the user's tag settings, as a hex value, or undefined for the theme color. */
function tagColor(tag: string, tagsSetting: UserSetting_TagsSetting | undefined): string | undefined {
  const metadata = tagsSetting ? findTagMetadata(tag, tagsSetting) : undefined;
  return colorToHex(metadata?.backgroundColor);
}

// `mbe-tag` is the editor's own class; the memo view finds tags by it.
const TAG_CLASS = cn("mbe-tag", tagStyles.base);
const DEFAULT_TAG_CLASS = cn(TAG_CLASS, tagStyles.defaultColor);
const CUSTOM_TAG_CLASS = cn(TAG_CLASS, tagStyles.customColor);

/**
 * How a #tag looks wherever a memo is shown, in the composer and the memo view alike:
 * an inline tint in the theme color, or in the color the user gave the tag, which the element
 * carries as `--tag-color` for tagStyles.customColor to draw from. `getTagsSetting`
 * is read when a block is decorated; call `editor.redecorate()` when it changes.
 */
export const memoTagOptions = (
  getTagsSetting: () => UserSetting_TagsSetting | undefined,
  isInteractive: () => boolean = () => false,
): Pick<TagsOptions, "class" | "attributes"> => ({
  class: (match) =>
    cn(tagColor(match.slice(1), getTagsSetting()) ? CUSTOM_TAG_CLASS : DEFAULT_TAG_CLASS, isInteractive() && tagStyles.interactive),
  attributes: (match): Record<string, string> => {
    const tag = match.slice(1);
    const color = tagColor(tag, getTagsSetting());
    return {
      "data-tag": tag,
      ...(color ? { style: `--tag-color: ${color}` } : {}),
      ...(isInteractive() ? { role: "button", tabindex: "0" } : {}),
    };
  },
});

const RESOLVED_MENTION_CLASS = cn("mbe-mention", mentionStyles.base);

/**
 * How an @mention looks wherever a memo is shown: in the primary color when the person
 * exists, as plain text otherwise. `isResolved` is read when a block is decorated; call
 * `editor.redecorate()` when it changes.
 */
export const memoMentionOptions = (isResolved: (username: string) => boolean): Pick<TagsOptions, "class" | "attributes"> => ({
  class: (match) => (isResolved(match.slice(1)) ? RESOLVED_MENTION_CLASS : "mbe-mention"),
  attributes: (match): Record<string, string> => {
    const username = match.slice(1);
    return isResolved(username)
      ? { "data-mention": username, "data-resolved": "", title: match }
      : { "data-mention": username, title: match };
  },
});

interface MemoExtensionOptions {
  /** `tags()` class and attributes, for the memo view's inline tags and colors. */
  readonly tags?: Pick<TagsOptions, "class" | "attributes" | "onClick">;
  /** `mentions()` class and attributes, for links to the people who exist. */
  readonly mentions?: Pick<TagsOptions, "class" | "attributes" | "onClick">;
}

/**
 * The extensions every memo surface reads with, the composer and the memo view
 * alike: math (KaTeX, loaded on demand), footnotes, #tags and @mentions,
 * highlighted code and Mermaid diagrams (drawn by Pele). Raw HTML is the
 * editor's `sanitizeHtml` option, memoSanitizeHtml. Everything the editor
 * renders shows its source at the caret while editing.
 */
export const memoExtensions = (options: MemoExtensionOptions = {}): Extension[] => [
  math({ render: renderMath }),
  footnotes(),
  tags(options.tags),
  mentions(options.mentions),
  codeHighlight(),
  { name: "memoViews", views: { "code:mermaid": renderDiagram } },
];

/** Images load from relative URLs and https only, as memos' sanitizer allowed; anything else is dropped. */
const isAllowedImageSource = (src: string): boolean => !/^[a-z][a-z0-9+.-]*:/i.test(src) || /^https:/i.test(src);

/**
 * memos' URL policy: images the memo names load from relative or https URLs only, and
 * managed attachment images then resolve to their served URL, which is the instance's
 * own origin and may be plain http. Links follow memos' link policy, which keeps a custom
 * scheme such as `obsidian://` or `slack://` and drops the ones that run script.
 */
export const memoResolveUrl =
  (attachments: readonly Attachment[] = []): ResolveUrl =>
  (url, kind) => {
    if (kind === "image") {
      return isAllowedImageSource(url) ? (resolveManagedAttachmentImageSource(url, [...attachments]) ?? url) : null;
    }
    return isAllowedLinkUrl(url.trim()) ? url.trim() : null;
  };

/**
 * The editor's look on @usememos/ui's tokens. Every color is one of the package's
 * CSS variables, set once for both schemes (`colors`), since the variables already
 * follow the active memos theme; `inherit` follows the `color-scheme` the theme sets
 * on the document. Keep the editor's yellow for `==highlight==` so it stays
 * distinct from a tag or a selection.
 */
export const MEMO_EDITOR_THEME: Theme = (() => {
  const colors = {
    text: "var(--mu-text)",
    muted: "var(--mu-text-secondary)",
    background: "transparent",
    accent: "var(--mu-accent)",
    link: "var(--mu-accent)",
    codeBackground: "var(--mu-well)",
    border: "var(--mu-line)",
    popupBackground: "var(--mu-surface)",
    popupBorder: "var(--mu-line)",
    hover: "var(--mu-hover)",
    danger: "var(--mu-danger)",
    calloutNote: "var(--mu-accent)",
    calloutTip: "var(--mu-success)",
    calloutImportant: "var(--mu-accent)",
    calloutWarning: "var(--mu-warning)",
    calloutCaution: "var(--mu-danger)",
  };
  return {
    colorScheme: "inherit",
    tokens: {
      colors,
      font: "inherit",
      mono: "var(--mu-font-mono)",
      fontSize: 16,
      lineHeight: 24,
      radius: "var(--mu-radius-md)",
      blockGap: 12,
    },
    classes: {
      heading: headingClasses,
      bold: "font-semibold",
      strike: "text-mu-text-secondary decoration-1",
      code: markdownStyles.inlineCode,
      codeBlock: markdownStyles.codeBlock,
      taskList: markdownStyles.taskList,
      link: markdownStyles.link,
      // The editor sizes and spaces its images; raw HTML images keep markdownStyles.image.
      image: "rounded-mu-lg",
    },
  };
})();

/** The editor's UI strings in the user's language. */
export const memoEditorLabels = (t: ReturnType<typeof useTranslate>): Partial<Labels> => ({
  text: t("editor.format.paragraph"),
  heading1: t("editor.format.heading-1"),
  heading2: t("editor.format.heading-2"),
  heading3: t("editor.format.heading-3"),
  heading4: t("editor.format.heading-4"),
  bulletList: t("editor.format.bullet-list"),
  numberedList: t("editor.format.ordered-list"),
  todoList: t("editor.format.task-list"),
  task: t("editor.blocks.task"),
  quote: t("editor.blocks.quote"),
  callout: t("editor.blocks.callout"),
  calloutNote: t("editor.blocks.callout-note"),
  calloutTip: t("editor.blocks.callout-tip"),
  calloutImportant: t("editor.blocks.callout-important"),
  calloutWarning: t("editor.blocks.callout-warning"),
  calloutCaution: t("editor.blocks.callout-caution"),
  details: t("editor.blocks.collapsible-section"),
  detailsHint: t("common.title"),
  expandSection: t("common.expand"),
  collapseSection: t("common.collapse"),
  code: t("editor.format.code-block"),
  table: t("editor.blocks.table"),
  divider: t("editor.blocks.divider"),
  noResults: t("editor.blocks.no-results"),
  suggestions: t("editor.suggestions"),
  commands: t("editor.blocks.commands"),
  loading: t("editor.blocks.loading"),
  duplicate: t("editor.blocks.duplicate"),
  delete: t("common.delete"),
  bold: t("editor.format.bold"),
  italic: t("editor.format.italic"),
  strike: t("editor.format.strikethrough"),
  inlineCode: t("editor.blocks.inline-code"),
  link: t("editor.format.link"),
  textStyle: t("editor.blocks.text-style"),
  list: t("editor.blocks.list-hint"),
  linkPlaceholder: t("editor.blocks.link-placeholder"),
  removeLink: t("editor.blocks.remove-link"),
  openLink: t("editor.blocks.open-link"),
  copyLink: t("editor.blocks.copy-link"),
  editLink: t("editor.blocks.edit-link"),
  blockHandle: t("editor.blocks.block-menu"),
  listHint: t("editor.blocks.list-hint"),
  quoteHint: t("editor.blocks.quote"),
  language: t("common.language"),
  plainText: t("editor.blocks.plain-text"),
  copyCode: t("common.copy"),
  copied: t("message.copied"),
  addRowAbove: t("editor.blocks.add-row-above"),
  addRowBelow: t("editor.blocks.add-row-below"),
  addColumnLeft: t("editor.blocks.add-column-left"),
  addColumnRight: t("editor.blocks.add-column-right"),
  deleteRow: t("editor.blocks.delete-row"),
  deleteColumn: t("editor.blocks.delete-column"),
  align: t("editor.blocks.align"),
  alignLeft: t("editor.blocks.align-left"),
  alignCenter: t("editor.blocks.align-center"),
  alignRight: t("editor.blocks.align-right"),
  tableSection: t("editor.blocks.table"),
  imageSection: t("editor.blocks.image"),
  imageAlignLeft: t("editor.blocks.image-align-left"),
  imageAlignCenter: t("editor.blocks.image-align-center"),
  imageAlignRight: t("editor.blocks.image-align-right"),
  resetImageSize: t("editor.blocks.reset-image-size"),
  altText: t("editor.blocks.alt-text"),
  altTextPlaceholder: t("editor.blocks.alt-text-placeholder"),
  imageUnavailable: t("editor.blocks.image-unavailable"),
  resizeImage: t("editor.blocks.resize-image"),
  footnotes: t("editor.footnotes"),
  backToReference: t("editor.back-to-reference"),
});
