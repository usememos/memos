import { Button, Combobox, Dialog, Field, Fieldset, Radio, RadioGroup, Select } from "@usememos/ui";
import { useState } from "react";
import { useTagCounts } from "@/hooks/useUserQueries";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import { useTranslate } from "@/utils/i18n";
import { isTagWithin, listWrittenTags } from "@/utils/tag-edit";
import { isCompleteTagValue } from "@/utils/tag-grammar";

interface Props {
  memos: Memo[];
  disabled: boolean;
  busy: boolean;
  onClose: () => void;
  /** Replaces `tag` and the tags under it in the named memos, or removes them when `replacement` is null. */
  onApply: (names: string[], tag: string, replacement: string | null) => void;
}

/** Every tag on the memos, with the parents of nested ones, and the memos it or a tag under it is on. */
function groupByTag(memos: Memo[]) {
  const groups = new Map<string, Set<string>>();
  for (const memo of memos) {
    for (const written of listWrittenTags(memo.content)) {
      const segments = written.split("/");
      for (let depth = 1; depth <= segments.length; depth++) {
        const tag = segments.slice(0, depth).join("/");
        const names = groups.get(tag) ?? new Set();
        groups.set(tag, names.add(memo.name));
      }
    }
  }
  return new Map([...groups].sort(([a], [b]) => a.localeCompare(b)));
}

export default function MemoBatchTagDialog({ memos, disabled, busy, onClose, onApply }: Props) {
  const t = useTranslate();
  const { data: counts } = useTagCounts(true);
  // Kept as opened: the memos lose the tag one by one while the change is applied.
  const [groups] = useState(() => groupByTag(memos));
  const choices = [...groups].map(([tag, { size }]) => ({ value: tag, label: `#${tag} (${size})` }));
  const [chosen, setTag] = useState<string | null>(null);
  const tag = chosen ?? (choices.length === 1 ? choices[0].value : null);
  const [mode, setMode] = useState<"replace" | "remove">("replace");
  const [input, setInput] = useState("");
  const [open, setOpen] = useState(false);

  const replacement = input.trim().replace(/^#/, "");
  const invalid = replacement !== "" && !isCompleteTagValue(replacement);
  const replacing = mode === "replace";
  const names = tag ? [...(groups.get(tag) ?? [])] : [];
  const valid = !!tag && (!replacing || (replacement !== "" && !invalid && replacement !== tag));
  const hasChildren = !!tag && choices.some(({ value }) => value !== tag && isTagWithin(value, tag));

  // A new name is valid. An empty popup would intercept the next tap in the dialog.
  const query = replacement.toLowerCase();
  const suggestions = Object.keys(counts ?? {})
    .filter((name) => name !== tag && name.toLowerCase().includes(query))
    .sort((a, b) => a.localeCompare(b));
  const action = t(replacing ? "memo.batch.replace-tag" : "memo.batch.remove-tag");

  return (
    <Dialog.Root open onOpenChange={(next) => !next && !busy && onClose()}>
      <Dialog.Popup closeLabel={t("common.close")}>
        <form
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (tag && valid && !disabled) onApply(names, tag, replacing ? replacement : null);
          }}
        >
          <Dialog.Title>{t("memo.batch.edit-tags")}</Dialog.Title>
          <div className="flex min-w-0 flex-col gap-1">
            <Select.Root items={choices} value={tag} disabled={busy} onValueChange={setTag}>
              <Select.Trigger aria-label={t("common.tags")}>
                <Select.Value placeholder={t("memo.batch.choose-tag")} />
              </Select.Trigger>
              <Select.Popup>
                {choices.map(({ value, label }) => (
                  <Select.Item key={value} value={value}>
                    {label}
                  </Select.Item>
                ))}
              </Select.Popup>
            </Select.Root>
            {hasChildren && <p className="mu-caption text-mu-text-secondary">{t("setting.tags.includes-children")}</p>}
          </div>
          <Field.Root>
            <Fieldset.Root
              render={<RadioGroup aria-label={t("memo.batch.edit-tags")} disabled={busy} value={mode} onValueChange={setMode} />}
            >
              <Field.Item>
                <Field.Label>
                  <Radio value="replace" />
                  {t("memo.batch.replace-tag")}
                </Field.Label>
              </Field.Item>
              <Field.Item>
                <Field.Label>
                  <Radio value="remove" />
                  {t("memo.batch.remove-tag")}
                </Field.Label>
              </Field.Item>
            </Fieldset.Root>
          </Field.Root>
          {replacing && (
            <Field.Root invalid={invalid}>
              <Field.Label>{t("memo.batch.new-tag")}</Field.Label>
              <Combobox.Root
                items={suggestions}
                limit={50}
                disabled={busy}
                inputValue={input}
                filter={null}
                open={open && suggestions.length > 0}
                onOpenChange={setOpen}
                onInputValueChange={(value, details) => {
                  if (["input-change", "item-press", "clear-press"].includes(details.reason)) setInput(value);
                }}
              >
                <Combobox.Input autoComplete="off" spellCheck={false} />
                <Combobox.Popup>
                  <Combobox.List>
                    {(name: string) => (
                      <Combobox.Item key={name} value={name}>
                        <span className="truncate">#{name}</span>
                      </Combobox.Item>
                    )}
                  </Combobox.List>
                </Combobox.Popup>
              </Combobox.Root>
              {invalid && (
                <Field.Error match role="alert">
                  {t("memo.batch.invalid-tag")}
                </Field.Error>
              )}
            </Field.Root>
          )}
          <Dialog.Footer>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={disabled || !valid} loading={busy} loadingLabel={action}>
              {names.length > 0 ? `${action} (${names.length})` : action}
            </Button>
          </Dialog.Footer>
        </form>
      </Dialog.Popup>
    </Dialog.Root>
  );
}
