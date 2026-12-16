import { Badge, Button, Dialog, List, Menu, Spinner } from "@usememos/ui";
import { ChevronDownIcon, EllipsisIcon, EyeIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { useCommentScopeFilter } from "@/hooks/useMemoFilters";
import { useTagSettings } from "@/hooks/useTagSettings";
import { useTagCounts } from "@/hooks/useUserQueries";
import { colorToHex } from "@/lib/color";
import { type TagRulePatch, tagRuleLabel, updateTagRule } from "@/lib/tag";
import { useTranslate } from "@/utils/i18n";
import { SettingList } from "./SettingList";
import SettingSection from "./SettingSection";
import TagRuleForm from "./TagRuleForm";

const PAGE_SIZE = 20;

type DialogState = { mode: "blur" } | { mode: "color"; editing?: string };

interface RuleListProps {
  title: string;
  emptyDescription: string;
  rules: string[];
  disabled: boolean;
  onAdd: () => void;
  children: (key: string, label: string) => ReactNode;
}

function RuleList({ title, emptyDescription, rules, disabled, onAdd, children }: RuleListProps) {
  const t = useTranslate();
  const [limit, setLimit] = useState(PAGE_SIZE);
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="mu-label text-mu-text">{title}</h2>
        <Button
          variant="ghost"
          disabled={disabled}
          icon={<PlusIcon />}
          onClick={onAdd}
          aria-label={`${t("setting.tags.add-tag")} · ${title}`}
        >
          {t("setting.tags.add-tag")}
        </Button>
      </div>
      {rules.length === 0 ? (
        <p className="max-w-2xl mu-caption text-mu-text-secondary">{emptyDescription}</p>
      ) : (
        <SettingList aria-label={title}>
          {rules.slice(0, limit).map((key) => (
            <List.Item key={key} className="flex items-center gap-3">
              {children(key, tagRuleLabel(key))}
            </List.Item>
          ))}
        </SettingList>
      )}
      {rules.length > limit && (
        <Button variant="neutral" className="self-center" onClick={() => setLimit(limit + PAGE_SIZE)}>
          {t("memo.show-more")}
        </Button>
      )}
    </section>
  );
}

export default function TagsSection() {
  const t = useTranslate();
  const { userName, userTagsSetting, saving, save } = useTagSettings();
  const { data: counts, isError, refetch } = useTagCounts(true, { filter: useCommentScopeFilter() });
  const [dialog, setDialog] = useState<DialogState>();
  const names = useMemo(() => Object.keys(counts ?? {}).sort((a, b) => a.localeCompare(b)), [counts]);
  const tags = userTagsSetting?.tags ?? {};
  if (!userName) return <Spinner />;

  const keys = Object.keys(tags).sort((a, b) => a.localeCompare(b));
  const blurred = keys.filter((key) => tags[key].blurContent);
  const colored = keys.filter((key) => tags[key].backgroundColor);
  const close = () => setDialog(undefined);
  const submit = async (key: string, patch: TagRulePatch) => {
    if (await save(updateTagRule(userTagsSetting, key, patch))) close();
  };

  return (
    <SettingSection title={t("setting.tags.label")} description={t("setting.tags.description")}>
      <RuleList
        title={t("setting.tags.blurred-memos")}
        emptyDescription={t("setting.tags.blur-empty")}
        rules={blurred}
        disabled={saving}
        onAdd={() => setDialog({ mode: "blur" })}
      >
        {(key, label) => {
          const hasChildren = label.startsWith("#") && names.some((tag) => tag.startsWith(`${label.slice(1)}/`));
          return (
            <>
              <span className="min-w-0 flex-1 truncate mu-body text-mu-text" title={label}>
                {label}
              </span>
              {hasChildren && (
                <span className="max-w-1/2 text-end mu-caption text-mu-text-secondary">{t("setting.tags.includes-children")}</span>
              )}
              <Menu.Root>
                <Menu.Trigger
                  render={
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={saving}
                      aria-label={`${t("common.more")} ${label}`}
                      icon={<EllipsisIcon />}
                    />
                  }
                />
                <Menu.Popup align="end">
                  <Menu.Group>
                    <Menu.GroupLabel className="max-w-64 truncate">{label}</Menu.GroupLabel>
                    <Menu.Item icon={<EyeIcon />} onClick={() => void submit(key, { blurContent: false })}>
                      {t("setting.tags.remove-blur")}
                    </Menu.Item>
                  </Menu.Group>
                </Menu.Popup>
              </Menu.Root>
            </>
          );
        }}
      </RuleList>
      <RuleList
        title={t("setting.tags.tag-colors")}
        emptyDescription={t("setting.tags.colors-empty")}
        rules={colored}
        disabled={saving}
        onAdd={() => setDialog({ mode: "color" })}
      >
        {(key, label) => {
          const color = colorToHex(tags[key].backgroundColor);
          return (
            <>
              <Badge color={color} className="min-w-0" title={label}>
                <span className="truncate">{label}</span>
              </Badge>
              <Button
                className="ms-auto shrink-0"
                variant="ghost"
                disabled={saving}
                aria-label={`${t("setting.tags.background-color")} ${label}`}
                iconEnd={<ChevronDownIcon />}
                onClick={() => setDialog({ mode: "color", editing: key })}
              >
                <span className="block size-4 rounded-full border border-mu-line" style={{ backgroundColor: color }} />
              </Button>
            </>
          );
        }}
      </RuleList>
      <Dialog.Root
        open={!!dialog}
        onOpenChange={(open) => {
          if (!open && !saving) close();
        }}
      >
        <Dialog.Popup closeLabel={t("common.close")}>
          <Dialog.Title>{dialog?.mode === "blur" ? t("setting.tags.blurred-memos") : t("setting.tags.tag-colors")}</Dialog.Title>
          {dialog && (
            <>
              {isError && !("editing" in dialog) && (
                <Button variant="neutral" onClick={() => void refetch()}>
                  {t("common.retry")}
                </Button>
              )}
              <TagRuleForm {...dialog} tags={tags} names={names} saving={saving} onSave={submit} onCancel={close} />
            </>
          )}
        </Dialog.Popup>
      </Dialog.Root>
    </SettingSection>
  );
}
