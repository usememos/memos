export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/** The editor scales heading sizes from the body. Lighten the last two levels to distinguish them from h4. */
export const headingClasses: Readonly<Partial<Record<HeadingLevel, string>>> = {
  5: "font-medium!",
  6: "font-medium! text-mu-text-secondary",
};

/**
 * App classes for Markdown elements, handed to the editor's `theme.classes`
 * (lib/memo-markdown.ts) and used by the app UI that renders into memos (link
 * cards, raw HTML). MemoMarkdown.css handles spacing shared by both surfaces.
 */
export const markdownStyles = {
  // Relative size so code inside headings scales with the heading.
  inlineCode: "font-mono text-[0.875em] bg-mu-well px-1 py-0.5 rounded-mu-md",
  // A code block drawn as a view (a Mermaid diagram) has no panel: its own shapes are filled with the well.
  codeBlock: "rich:not-[.mbe-view-block]:bg-mu-well!",
  // Keep the editor's white checkmark readable when Dark uses a pale accent.
  taskList:
    "[--mbe-border:var(--mu-control-edge)] [--mbe-accent:light-dark(var(--mu-accent),color-mix(in_oklab,var(--mu-accent)_55%,var(--mu-surface)))]",
  link: "text-mu-accent underline decoration-mu-accent/65 underline-offset-3 transition-colors hover:decoration-mu-accent",
  image: "max-w-full my-2 rounded-mu-lg",
} as const;

/**
 * `#tag` styling wherever the editor shows a memo. In rich text and the memo view a tag
 * inherits the surrounding typography with a quiet inline fill. In source mode the
 * `rich:` variant (index.css) leaves only the text and its color.
 */
export const tagStyles = {
  base: "rich:inline rich:rounded-mu-sm rich:border rich:border-transparent rich:px-0.5",
  interactive: "mu-focus rich:focus-visible:border-mu-focus touch-manipulation",
  /** A lighter fill than inline code. Let the browser slice the decoration across lines. */
  defaultColor: "text-mu-text rich:bg-mu-well/55 rich:[&[role=button]]:hover:bg-mu-hover",
  /**
   * The user's color, read from `--tag-color` on the element, as the package's Badge `color` draws
   * it: lightness kept between 50% and 75%, then clipped to sRGB before the 18% tint.
   * The text stays ink so user-chosen colors cannot reduce its contrast.
   */
  customColor:
    "text-mu-text rich:[--tag-tint:color(from_oklch(from_var(--tag-color)_clamp(0.5,l,0.75)_c_h)_srgb_clamp(0,r,1)_clamp(0,g,1)_clamp(0,b,1))] rich:bg-[color-mix(in_srgb,var(--tag-tint)_18%,transparent)] rich:[&[role=button]]:hover:bg-[color-mix(in_srgb,var(--tag-tint)_26%,transparent)]",
} as const;

/**
 * `@mention` styling for a resolved mention in the memo view. Unlike a tag this is
 * not a pill — it is a primary-colored accent, underlined on hover.
 */
export const mentionStyles = {
  base: "text-mu-accent rich:font-medium underline-offset-3",
} as const;
