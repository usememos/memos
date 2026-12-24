import { Button, Dialog, Field, Fieldset, Radio, RadioGroup, Select } from "@usememos/ui";
import { EyeIcon } from "lucide-react";
import { useState } from "react";
import SpaceIcon from "@/components/SpaceIcon";
import VisibilityIcon from "@/components/VisibilityIcon";
import type { MemoAudienceUpdate } from "@/hooks/useMemoQueries";
import { extractSpaceUidFromName, getDuplicateSpaceTitles } from "@/lib/space-display";
import { type Memo, Visibility } from "@/types/proto/api/memo_service_pb";
import type { Space } from "@/types/proto/api/space_service_pb";
import { useTranslate } from "@/utils/i18n";
import { getAssignableVisibilityOptions } from "@/utils/memo";

interface Props {
  moving: boolean;
  memos: Memo[];
  spaces: Space[];
  disabled: boolean;
  busy: boolean;
  onClose: () => void;
  onApply: (updates: MemoAudienceUpdate[]) => void;
}

// An empty destination removes placement. A missing destination leaves it alone.
function planChanges(memos: Memo[], destination: string | null, audience: Visibility | null) {
  const updates: MemoAudienceUpdate[] = [];
  const counts = new Map<Visibility, number>();
  let membersBecomePrivate = false;
  for (const memo of memos) {
    const moving = destination !== null && destination !== (memo.space ?? "");
    const members = memo.visibility === Visibility.SPACE;
    let kept = memo.visibility;
    if (members && destination === "") {
      kept = Visibility.PRIVATE;
      membersBecomePrivate = true;
    }
    counts.set(kept, (counts.get(kept) ?? 0) + 1);
    const visibility = audience ?? kept;
    if (!moving && visibility === memo.visibility) continue;

    const update: MemoAudienceUpdate = { name: memo.name };
    // Bind a members-only audience to the Space shown, even if the memo moves during the batch.
    if (moving || audience === Visibility.SPACE) update.space = destination ?? memo.space;
    if (audience !== null || members) update.visibility = visibility;
    updates.push(update);
  }
  return { updates, counts, membersBecomePrivate };
}

export default function MemoBatchEditDialog({ moving, memos, spaces, disabled, busy, onClose, onApply }: Props) {
  const t = useTranslate();
  const [destination, setDestination] = useState<string | null>(null);
  const [audience, setAudience] = useState<Visibility | null>(null);
  const commonSpace = memos.every((memo) => memo.space === memos[0].space) ? memos[0]?.space : undefined;
  const duplicates = getDuplicateSpaceTitles(spaces);
  const choices = spaces.map(({ name, title, icon }) => ({
    value: name,
    label: duplicates.has(title) ? `${title} (${extractSpaceUidFromName(name)})` : title,
    icon,
  }));
  const target = choices.find(({ value }) => value === (moving ? destination : commonSpace));
  const destinations = choices.filter(({ value }) => value !== commonSpace);
  if (memos.some((memo) => memo.space)) destinations.push({ value: "remove", label: t("memo.batch.remove"), icon: undefined });
  const ready = !moving || destinations.some(({ value }) => value === destination);
  const removing = destination === "remove";
  const { updates, counts, membersBecomePrivate } = planChanges(memos, removing ? "" : destination, audience);
  const valid = ready && (audience !== Visibility.SPACE || !!target) && updates.length > 0;

  const kept = counts.size === 1 ? counts.keys().next().value : undefined;
  const current = audience ?? kept;
  const changeAudience = (value: Visibility | null) => setAudience(!value || value === kept ? null : value);
  const audiences = getAssignableVisibilityOptions({ hasSpacePlacement: !!target, current: !ready ? kept : undefined }).map((option) => ({
    value: option.value,
    label: option.requiresSpace && target ? t(option.descriptionKey, { space: target.label }) : t(option.audienceKey),
  }));
  let description: string | undefined;
  if (audience === Visibility.SPACE) description = t("memo.batch.revoke");
  else if (audience === Visibility.PUBLIC) description = t("memo.visibility.public-description");
  else if (audience !== null) description = t("memo.batch.links");
  else if (membersBecomePrivate) description = `${t("memo.audience.space")} → ${t("memo.audience.private")}`;
  else if (moving && ready && counts.size > 1) {
    description = audiences
      .filter(({ value }) => counts.has(value))
      .map(({ value, label }) => `${label} (${counts.get(value)})`)
      .join(" · ");
  }

  if (moving && !kept) audiences.unshift({ value: Visibility.VISIBILITY_UNSPECIFIED, label: t("memo.batch.keep") });
  const action = t(!moving ? "common.update" : removing ? "memo.batch.remove" : "memo.batch.move-confirm");
  const count = ready ? updates.length : memos.length;

  return (
    <Dialog.Root open onOpenChange={(open) => !open && !busy && onClose()}>
      <Dialog.Popup closeLabel={t("common.close")}>
        <Dialog.Title>{t(moving ? "memo.batch.move" : "memo.batch.visibility")}</Dialog.Title>
        {moving ? (
          <div className="flex min-w-0 flex-col gap-1">
            <Select.Root
              items={destinations}
              value={destination}
              disabled={busy}
              onValueChange={(value) => {
                setDestination(value);
                setAudience(null);
              }}
            >
              <Select.Trigger aria-label={t("space.current")}>
                {target && <SpaceIcon icon={target.icon} variant="trigger" />}
                <Select.Value placeholder={t("memo.batch.choose-space")} />
              </Select.Trigger>
              <Select.Popup>
                {destinations.map(({ value, label, icon }) => (
                  <Select.Item key={value} value={value} icon={value !== "remove" ? <SpaceIcon icon={icon} variant="menu" /> : undefined}>
                    {label}
                  </Select.Item>
                ))}
              </Select.Popup>
            </Select.Root>
            <Select.Root
              items={audiences}
              disabled={busy || !ready}
              value={current ?? Visibility.VISIBILITY_UNSPECIFIED}
              onValueChange={changeAudience}
            >
              <Select.Trigger variant="ghost" className="w-fit max-w-full self-start" aria-label={t("common.visibility")}>
                {current ? <VisibilityIcon visibility={current} /> : <EyeIcon className="mu-icon" />}
                <Select.Value />
              </Select.Trigger>
              <Select.Popup>
                {audiences.map(({ value, label }) => (
                  <Select.Item key={value} value={value} icon={value ? <VisibilityIcon visibility={value} /> : <EyeIcon />}>
                    {label}
                  </Select.Item>
                ))}
              </Select.Popup>
            </Select.Root>
          </div>
        ) : (
          <Field.Root>
            <Fieldset.Root
              render={
                <RadioGroup aria-label={t("common.visibility")} disabled={busy} value={current ?? null} onValueChange={changeAudience} />
              }
            >
              {audiences.map(({ value, label }) => (
                <Field.Item key={value}>
                  <Field.Label className="wrap-anywhere">
                    <Radio value={value} />
                    {label}
                  </Field.Label>
                </Field.Item>
              ))}
            </Fieldset.Root>
          </Field.Root>
        )}
        {description && (
          <p className="mu-caption text-mu-text-secondary wrap-anywhere" aria-live="polite">
            {description}
          </p>
        )}
        <Dialog.Footer>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" disabled={disabled || !valid} loading={busy} loadingLabel={action} onClick={() => onApply(updates)}>
            {count > 0 ? `${action} (${count})` : action}
          </Button>
        </Dialog.Footer>
      </Dialog.Popup>
    </Dialog.Root>
  );
}
