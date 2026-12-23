import { Button, Tooltip } from "@usememos/ui";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import type { MemoBlur } from "@/lib/memo-blur";
import { useTranslate } from "@/utils/i18n";

export default function BlurToggle({ blur }: { blur: MemoBlur }) {
  const t = useTranslate();
  if (!blur.toggle) return null;
  const label = blur.hidden ? t("memo.show-content") : t("setting.tags.blur-content");
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={
          <Button variant="ghost" size="sm" icon={blur.hidden ? <EyeIcon /> : <EyeOffIcon />} aria-label={label} onClick={blur.toggle} />
        }
      />
      <Tooltip.Popup>{label}</Tooltip.Popup>
    </Tooltip.Root>
  );
}
