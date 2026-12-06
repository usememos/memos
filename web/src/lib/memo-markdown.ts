import {
  type Block,
  blockIndex,
  commands,
  type Doc,
  type Editor,
  type Extension,
  footnotes,
  getBlock,
  inlineText,
  isPlainTextBlock,
  isTextBlock,
  type Labels,
  type ListItemBlock,
  math,
  mentions,
  paragraph,
  parseMarkdown,
  plain,
  quoteKind,
  type ResolveUrl,
  type SanitizeHtml,
  type Span,
  type SyntaxView,
  scanMentions,
  scanTags,
  type TagScanner,
  type TagsOptions,
  type Theme,
  tags,
} from "@usememos/editor";
import { highlightLoadedCode, loadHighlighter } from "@/lib/code-highlight";
import { colorToHex } from "@/lib/color";
import { headingClasses, markdownStyles, mentionStyles, tagStyles } from "@/lib/markdownStyles";
import { MEMO_MARKDOWN, MEMO_SYNTAX } from "@/lib/memo-ast";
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
  katexPromise ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(([module]) => {
    katexModule = module.default;
    return katexModule;
  });
  return katexPromise;
};

/** Renders TeX with KaTeX, loading it the first time; the editor shows the source meanwhile. */
const renderMath = (tex: string, element: HTMLElement, { displayMode }: { readonly displayMode: boolean }) => {
  const render = (katex: KatexModule) => katex.render(tex, element, { displayMode, throwOnError: false, strict: false });
  if (katexModule) return render(katexModule);
  return loadKatex().then(render);
};

/** Editors whose code needs highlighting again once a language finishes loading. */
const highlightedEditors = new Set<import("@usememos/editor").Editor>();
/** Languages loading now, so each load redecorates the editors once, however many blocks wait for it. */
const loadingLanguages = new Set<string>();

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
        loadingLanguages.add(key);
        void loadHighlighter(language)
          .then(
            () => highlightedEditors.forEach((editor) => editor.redecorate()),
            () => undefined,
          )
          .finally(() => loadingLanguages.delete(key));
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
  htmlSanitizerPromise ??= import("@/lib/sanitized-html").then((module) => {
    htmlSanitizer = module.sanitizeMemoHtml;
    return htmlSanitizer;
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
  plainTextClipboard(),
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
 * on the document. No `highlight` token: memos' HTML sanitizer drops `<mark>`, and
 * should it ever pass, the editor's yellow is what a highlighter means, where a
 * tint of the primary color would read as a tag pill or a selection.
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
      code: markdownStyles.inlineCode,
      codeBlock: markdownStyles.codeBlock,
      taskList: markdownStyles.taskList,
      link: markdownStyles.link,
      // The editor sizes and spaces its images; raw HTML images keep markdownStyles.image.
      image: "rounded-mu-lg",
    },
  };
})();

/** The composer's look in focus mode: the same theme, set larger for writing at length. */
export const MEMO_FOCUS_EDITOR_THEME: Theme = {
  ...MEMO_EDITOR_THEME,
  tokens: { ...MEMO_EDITOR_THEME.tokens, fontSize: 17, lineHeight: 28 },
};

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

/** Whether a span is literal text for tags: not code, raw HTML, a link, an image, or an extension token. */
const isLiteralSpan = (span: Span): boolean =>
  Boolean(span.link || span.image || span.token || span.marks.includes("code") || span.marks.includes("html"));

/** The inline containers of a block: its content, or every table cell. */
function* blockContainers(block: Block): Generator<readonly Span[]> {
  if (block.type === "table") {
    for (const row of block.rows) for (const cell of row) yield cell;
    return;
  }
  if (isTextBlock(block) && !isPlainTextBlock(block)) yield block.content;
}

/**
 * Matches of `scan` in a document, without the trigger, in order and without
 * duplicates. Each run of text with one format is scanned on its own, as the
 * editor's `tags()` and `mentions()` highlighting does, so code, links and
 * other literal text never count.
 */
const collectMatches = (blocks: readonly Block[], scan: TagScanner): string[] => {
  const found = new Set<string>();
  for (const block of blocks) {
    for (const content of blockContainers(block)) {
      for (const span of content) {
        if (isLiteralSpan(span)) continue;
        for (const range of scan(span.text, 0, span.text.length)) found.add(span.text.slice(range.from + 1, range.to));
      }
    }
  }
  return [...found];
};

/** Tags written in a document, as highlighted: `#work/project` gives `work/project`. */
export const collectTags = (blocks: readonly Block[]): string[] => collectMatches(blocks, scanTags);

/** Custom clipboard MIME type carrying Memos Markdown without triggering HTML formatting in external apps. */
export const MEMO_CLIPBOARD_MARKDOWN_MIME = "application/x-memos-markdown";

const INTERNAL_MARKDOWN_HTML_RE = /data-mbe-markdown="([^"]*)"/;

const spansToPlainText = (spans: readonly Span[]): string => spans.map((span) => (span.image ? span.image.alt : span.text)).join("");

interface ListCounter {
  readonly type: ListItemBlock["listType"];
  next: number;
}

const listItemToPlainText = (block: ListItemBlock, counters: (ListCounter | undefined)[]): string => {
  counters.length = block.indent + 1;
  const indent = "  ".repeat(block.indent);
  if (block.listType !== "ordered") {
    counters[block.indent] = { type: block.listType, next: 1 };
    return `${indent}${spansToPlainText(block.content)}`;
  }
  const previous = counters[block.indent];
  const number = block.start ?? (previous?.type === "ordered" ? previous.next : 1);
  counters[block.indent] = { type: "ordered", next: number + 1 };
  return `${indent}${number}. ${spansToPlainText(block.content)}`;
};

const blockToPlainText = (block: Block, counters: (ListCounter | undefined)[]): string | null => {
  if (block.type !== "listItem") {
    counters.length = 0;
  }
  switch (block.type) {
    case "paragraph":
    case "heading":
    case "quote":
    case "details":
      return spansToPlainText(block.content);
    case "listItem":
      return listItemToPlainText(block, counters);
    case "code":
    case "raw":
      return inlineText(block.content);
    case "table":
      return block.rows.map((row) => row.map(spansToPlainText).join("\t")).join("\n");
    case "divider":
    case "detailsEnd":
      return null;
  }
};

/** Renders memo Markdown as visible plain text without formatting markers. */
export const markdownToPlainText = (markdown: string): string => {
  const { blocks } = parseMemoMarkdown(markdown);
  const parts: string[] = [];
  const counters: (ListCounter | undefined)[] = [];
  let prevBlock: Block | null = null;
  for (const block of blocks) {
    const sameQuoteContext =
      prevBlock !== null && quoteKind(prevBlock) === quoteKind(block) && !(block.type === "listItem" && block.quoteStart);
    if (block.type === "listItem" && prevBlock?.type === "listItem" && !sameQuoteContext) {
      counters.length = 0;
    }
    const outerIsOrdered = counters[0]?.type === "ordered";
    const text = blockToPlainText(block, counters);
    const previous = prevBlock;
    prevBlock = block;
    if (text === null) continue;
    if (parts.length > 0) {
      // Keep nested items (indent > 0) and consecutive top-level items of the same list kind and quote context tight;
      // separate top-level ordered <-> unordered or quote transitions with a blank line.
      const sameListRun =
        sameQuoteContext &&
        previous?.type === "listItem" &&
        block.type === "listItem" &&
        (block.indent > 0 || (block.listType === "ordered") === outerIsOrdered);
      parts.push(sameListRun ? "\n" : "\n\n");
    }
    parts.push(text);
  }
  return parts.join("");
};

// SHORTCUT(revisit-when: @usememos/editor exposes a public block-selection helper on Editor)
const hasBlockSelection = (editor: Editor): boolean => editor.root.querySelector(".mbe-block-selected") !== null;

const isSinglePlainTextBlock = (editor: Editor): boolean => {
  const { anchor, focus } = editor.state.selection;
  const focusBlock = getBlock(editor.state.doc, focus.blockId);
  return !hasBlockSelection(editor) && anchor.blockId === focus.blockId && Boolean(focusBlock && isPlainTextBlock(focusBlock));
};

const replaceSelectedBlocks = (editor: Editor, fragment: readonly Block[]): boolean => {
  return editor.run((state) => {
    const anchorIndex = blockIndex(state.doc, state.selection.anchor.blockId);
    const focusIndex = blockIndex(state.doc, state.selection.focus.blockId);
    if (anchorIndex < 0 || focusIndex < 0) return state;
    const range = { from: Math.min(anchorIndex, focusIndex), to: Math.max(anchorIndex, focusIndex) };
    return commands.replaceBlocks(state, range, fragment);
  });
};

const isPlainPasteShortcut = (event: KeyboardEvent): boolean =>
  (event.ctrlKey || event.metaKey) && !event.altKey && event.shiftKey && (event.key.toLowerCase() === "v" || event.code === "KeyV");

/**
 * Copies visible plain text by default while keeping lossless Memos Markdown in a
 * custom clipboard type for pastes back into Memos (unless `Mod+Shift+V` is used).
 */
const plainTextClipboard = (): Extension => {
  const plainPasteNext = new WeakSet<Editor>();

  return {
    name: "plainTextClipboard",
    onCreate: ({ editor }) => {
      let cutInsidePlainBlock: boolean | null = null;

      const onKeyDown = (event: KeyboardEvent) => {
        if (isPlainPasteShortcut(event)) {
          plainPasteNext.add(editor);
          return;
        }
        if (!["Control", "Meta", "Shift", "Alt"].includes(event.key)) {
          plainPasteNext.delete(editor);
        }
      };

      const onKeyUp = (event: KeyboardEvent) => {
        if (event.key.toLowerCase() === "v" || event.code === "KeyV" || ["Control", "Meta", "Shift"].includes(event.key)) {
          plainPasteNext.delete(editor);
        }
      };

      const onFocusOut = () => {
        plainPasteNext.delete(editor);
      };

      // Record pre-deletion selection before Editor.onCopy(e, true) deletes the cut range.
      const onBeforeCut = () => {
        cutInsidePlainBlock = isSinglePlainTextBlock(editor);
      };

      // Relies on Editor registering its copy/cut listeners on editor.root before onCreate() without stopPropagation().
      // SHORTCUT(revisit-when: @usememos/editor exposes a native onCopy or clipboard serialization extension hook)
      const onCopyOrCut = (event: ClipboardEvent) => {
        const preCutInsidePlainBlock = cutInsidePlainBlock;
        cutInsidePlainBlock = null;
        if (editor.mode !== "rich" || !event.defaultPrevented || !event.clipboardData) return;
        const html = event.clipboardData.getData("text/html");
        const match = INTERNAL_MARKDOWN_HTML_RE.exec(html);
        if (!match) return;

        let markdown: string;
        try {
          markdown = decodeURIComponent(match[1]!);
        } catch {
          return;
        }

        const currentPlain = event.clipboardData.getData("text/plain");
        const insidePlainBlock =
          event.type === "cut" ? (preCutInsidePlainBlock ?? isSinglePlainTextBlock(editor)) : isSinglePlainTextBlock(editor);
        // Editor already writes unescaped text for plain-text blocks (`code`/`raw`/`details`) when it differs from serialized Markdown.
        const plain = currentPlain && (currentPlain !== markdown || insidePlainBlock) ? currentPlain : markdownToPlainText(markdown);

        event.clipboardData.clearData?.("text/html");
        event.clipboardData.setData("text/plain", plain);
        if (markdown !== plain) {
          event.clipboardData.setData(MEMO_CLIPBOARD_MARKDOWN_MIME, markdown);
        }
      };

      editor.root.addEventListener("keydown", onKeyDown);
      editor.root.addEventListener("keyup", onKeyUp);
      editor.root.addEventListener("focusout", onFocusOut);
      editor.root.addEventListener("cut", onBeforeCut, true);
      editor.root.addEventListener("copy", onCopyOrCut);
      editor.root.addEventListener("cut", onCopyOrCut);
      return () => {
        plainPasteNext.delete(editor);
        editor.root.removeEventListener("keydown", onKeyDown);
        editor.root.removeEventListener("keyup", onKeyUp);
        editor.root.removeEventListener("focusout", onFocusOut);
        editor.root.removeEventListener("cut", onBeforeCut, true);
        editor.root.removeEventListener("copy", onCopyOrCut);
        editor.root.removeEventListener("cut", onCopyOrCut);
      };
    },
    handlePaste: ({ editor, event }) => {
      const plainOnly = plainPasteNext.delete(editor);
      if (plainOnly) {
        const text = event.clipboardData?.getData("text/plain");
        if (!text) return true;
        const normalized = text.replace(/\r\n?/g, "\n");
        if (editor.mode === "source" || isSinglePlainTextBlock(editor) || editor.isActive("code")) {
          return editor.commands.insertText(normalized);
        }
        const fragment = normalized.split("\n").map((line) => paragraph(plain(line)));
        if (hasBlockSelection(editor)) {
          return replaceSelectedBlocks(editor, fragment);
        }
        return editor.run((state) => commands.insertBlocks(state, fragment));
      }

      const markdown = event.clipboardData?.getData(MEMO_CLIPBOARD_MARKDOWN_MIME);
      if (!markdown) return false;

      if (editor.mode === "rich") {
        if (hasBlockSelection(editor)) {
          return replaceSelectedBlocks(editor, parseMemoMarkdown(markdown).blocks);
        }
        if (isSinglePlainTextBlock(editor) || editor.isActive("code")) {
          return false;
        }
      }

      return editor.commands.insertMarkdown(markdown);
    },
  };
};

/** Parses a memo the way the composer and the memo view read it. */
export const parseMemoMarkdown = (markdown: string): Doc => parseMarkdown(markdown, { ...MEMO_MARKDOWN, syntax: MEMO_SYNTAX });

/**
 * Usernames a memo mentions, as the memo view highlights them: `@name` outside code,
 * links and other literal text. Only these need resolving to profile links.
 */
export const extractMentionUsernames = (markdown: string): string[] =>
  markdown.includes("@") ? collectMatches(parseMemoMarkdown(markdown).blocks, scanMentions) : [];
