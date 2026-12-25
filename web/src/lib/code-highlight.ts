import type { Theme } from "@pierre/highlights";
import type { Decoration } from "@usememos/editor";
import { checkReachability, getReachability, onReachable } from "@/lib/offline/reachability";

type CodeHighlighter = (code: string) => Decoration[];
const readyHighlighters = new Map<string, CodeHighlighter>();
const plainTextLanguages = new Set(["", "plain", "plaintext", "text", "txt"]);

// GitHub Light targets white. These syntax colors also need 4.5:1 on the darker Paper and Light code wells.
const lightSyntax: Record<string, string> = {
  comment: "#565e69",
  "comment.doc": "#565e69",
  "comment.documentation": "#565e69",
  predictive: "#565e69",
  hint: "#565e69",
  keyword: "#b12739",
  preproc: "#b12739",
  constructor: "#17652e",
  tag: "#17652e",
  selector: "#17652e",
  "diff.plus": "#17652e",
  "variable.member": "#9a4308",
};

/** Keep structural punctuation plain without adding decoration spans. */
const codeTheme = (theme: Theme, colors?: Record<string, string>): Theme => {
  const foreground = theme.style["editor.foreground"] ?? theme.style.text;
  const syntax = { ...theme.style.syntax };
  for (const name of Object.keys(syntax)) {
    if (name === "operator" || name === "keyword.operator" || name === "punctuation" || name.startsWith("punctuation.")) {
      syntax[name] = { color: foreground };
    } else if (colors && Object.hasOwn(colors, name)) {
      syntax[name] = { color: colors[name] };
    }
  }
  return { ...theme, style: { ...theme.style, syntax } };
};

/** Load the Wasm engine and just the two themes we use, only when a code block needs them. */
const loadHighlights = () =>
  Promise.all([
    import("@pierre/highlights"),
    import("@pierre/highlights/themes/github-light"),
    import("@pierre/highlights/themes/github-dark-dimmed"),
  ]).then(([{ codeToTokens, isSupportedLanguage }, light, dark]) => ({
    codeToTokens,
    isSupportedLanguage,
    themes: { light: codeTheme(light.default, lightSyntax), dark: codeTheme(dark.default) },
  }));

type HighlightsModule = Awaited<ReturnType<typeof loadHighlights>>;
const MAX_ONLINE_RETRIES = 2;
const ONLINE_RETRY_BASE_MS = 1_000;
let highlightsModule: HighlightsModule | undefined;
let highlightsPromise: Promise<HighlightsModule> | undefined;
let highlightsFailed = false;
let reachabilityEpoch = 0;
let onlineRetries = 0;
let onlineRetryTimer: ReturnType<typeof setTimeout> | undefined;
const recoveryListeners = new Set<() => void>();

const clearOnlineRetry = () => {
  if (onlineRetryTimer !== undefined) {
    clearTimeout(onlineRetryTimer);
    onlineRetryTimer = undefined;
  }
};

const notifyRecovery = () => {
  highlightsFailed = false;
  for (const listener of recoveryListeners) listener();
};

/** Calls `listener` when a failed engine load is cleared for retry after reconnecting. */
export const onHighlighterRecovery = (listener: () => void): (() => void) => {
  recoveryListeners.add(listener);
  return () => {
    recoveryListeners.delete(listener);
  };
};

onReachable(() => {
  reachabilityEpoch++;
  onlineRetries = 0;
  clearOnlineRetry();
  const hadPending = !highlightsModule && Boolean(highlightsPromise);
  // Drop an unsettled pre-reconnect load so callers after reconnect do not share a doomed attempt.
  if (!highlightsModule) highlightsPromise = undefined;
  if (!highlightsFailed && !hadPending) return;
  notifyRecovery();
});

const getHighlights = (): Promise<HighlightsModule> => {
  if (highlightsModule) return Promise.resolve(highlightsModule);
  if (!highlightsPromise) {
    const pending = loadHighlights()
      .then((loaded) => {
        highlightsModule = loaded;
        onlineRetries = 0;
        clearOnlineRetry();
        return loaded;
      })
      .catch((error) => {
        if (highlightsPromise === pending) highlightsPromise = undefined;
        throw error;
      });
    highlightsPromise = pending;
  }
  return highlightsPromise;
};

/**
 * Loads a token highlighter. Returns `true` once the language is settled (highlighted,
 * unsupported, or plain in browsers without `light-dark()`), or `false` when the engine
 * failed to load and can be retried after reconnecting.
 */
export const loadHighlighter = async (language: string): Promise<boolean> => {
  const key = language.trim().toLowerCase();
  if (plainTextLanguages.has(key) || readyHighlighters.has(key)) return true;

  // The editor follows the document's color-scheme. Older browsers keep plain code.
  const supportsThemeColors = typeof CSS === "undefined" || !CSS.supports || CSS.supports("color", "light-dark(black, white)");
  if (!supportsThemeColors) {
    readyHighlighters.set(key, () => []);
    return true;
  }

  let highlights: HighlightsModule | undefined;
  while (!highlights) {
    const epoch = reachabilityEpoch;
    highlights = (await getHighlights().catch(() => undefined)) ?? highlightsModule;
    if (!highlights && epoch === reachabilityEpoch) {
      highlightsFailed = true;
      // Dynamic import() bypasses reachabilityFetch; probe so a silent outage transitions to
      // unreachable, and schedule a bounded retry if the server already answers.
      if (getReachability() === "online") {
        const failedEpoch = epoch;
        void checkReachability().then((reachable) => {
          if (!reachable || highlightsModule || !highlightsFailed || failedEpoch !== reachabilityEpoch) return;
          if (onlineRetryTimer !== undefined || onlineRetries >= MAX_ONLINE_RETRIES) return;
          const delay = ONLINE_RETRY_BASE_MS * 2 ** onlineRetries++;
          onlineRetryTimer = setTimeout(() => {
            onlineRetryTimer = undefined;
            if (highlightsModule || !highlightsFailed || failedEpoch !== reachabilityEpoch) return;
            notifyRecovery();
          }, delay);
        });
      }
      return false;
    }
  }

  highlightsFailed = false;
  if (highlights.isSupportedLanguage(key)) {
    readyHighlighters.set(key, (code) => {
      const { tokens, fg } = highlights.codeToTokens(code, { lang: key, themes: highlights.themes, defaultColor: "light-dark()" });
      return tokens.flatMap((line) =>
        line
          .filter((token) => token.htmlStyle && !(Object.keys(token.htmlStyle).length === 1 && token.htmlStyle.color === fg))
          .map((token) => ({
            from: token.offset,
            to: token.offset + token.content.length,
            class: "memos-code-token",
            attributes: {
              style: Object.entries(token.htmlStyle ?? {})
                .map(([name, value]) => `${name}:${value}`)
                .join(";"),
            },
          })),
      );
    });
    return true;
  }

  readyHighlighters.set(key, () => []);
  return true;
};

/** Text decorations, or undefined until loaded. Plain text and failed engine loads awaiting recovery return empty decorations. */
export const highlightLoadedCode = (code: string, language: string): Decoration[] | undefined => {
  const key = language.trim().toLowerCase();
  if (!code || plainTextLanguages.has(key)) return [];
  const highlighter = readyHighlighters.get(key);
  if (highlighter) return highlighter(code);
  return highlightsFailed ? [] : undefined;
};
