import { useDeferredValue, useMemo } from "react";
import i18n from "@/i18n";
import { countMemoText } from "@/lib/text-count";
import { useTranslate } from "@/utils/i18n";
import { useEditorSelector } from "../state";

/** The draft's words and characters. Hidden until there is text to count. */
export function TextCount() {
  const t = useTranslate();
  // Counting parses the whole draft, so it yields to typing in a long one.
  const content = useDeferredValue(useEditorSelector((s) => s.content));
  const { words, characters } = useMemo(() => countMemoText(content), [content]);
  if (characters === 0) return null;
  return (
    <span className="min-w-0 text-balance text-end mu-caption text-mu-text-secondary tabular-nums">
      {t("editor.text-count", {
        words: words.toLocaleString(i18n.language),
        characters: characters.toLocaleString(i18n.language),
      })}
    </span>
  );
}
