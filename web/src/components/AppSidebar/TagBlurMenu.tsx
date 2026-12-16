import { Button, Menu } from "@usememos/ui";
import { EyeOffIcon, MoreHorizontalIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTagSettings } from "@/hooks/useTagSettings";
import { tagBlurKey, tagBlurSource, tagRuleLabel, updateTagRule } from "@/lib/tag";
import { useTranslate } from "@/utils/i18n";

type RenderTrigger = (tag: string) => ReactNode;

/** Both tag layouts share one popup. Match rules only for the tag whose menu is open. */
export function TagBlurMenu({ children }: { children: (trigger?: RenderTrigger) => ReactNode }) {
  const t = useTranslate();
  const { userName, userTagsSetting, save, saving } = useTagSettings();
  if (!userName) return children();

  const rows = children((tag) => (
    <Menu.Trigger
      payload={tag}
      aria-label={`${t("common.more")} #${tag}`}
      render={
        <Button
          variant="ghost"
          size="sm"
          icon={<MoreHorizontalIcon />}
          className="pointer-fine:opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100"
        />
      }
    />
  ));

  const popup = (tag: string) => {
    const key = tagBlurKey(tag);
    const source = tagBlurSource(tag, userTagsSetting?.tags ?? {});
    return (
      <Menu.Group>
        <Menu.GroupLabel>{source ? tagRuleLabel(source) : `#${tag}`}</Menu.GroupLabel>
        <Menu.CheckboxItem
          checked={!!source}
          disabled={saving || (!!source && source !== key)}
          onCheckedChange={(blurContent) => void save(updateTagRule(userTagsSetting, key, { blurContent }))}
          closeOnClick
          icon={<EyeOffIcon />}
        >
          {t("setting.tags.blur-content")}
        </Menu.CheckboxItem>
      </Menu.Group>
    );
  };

  return (
    <Menu.Root<string> modal={false}>
      {({ payload }) => (
        <>
          {rows}
          <Menu.Popup align="end">{payload && popup(payload)}</Menu.Popup>
        </>
      )}
    </Menu.Root>
  );
}
