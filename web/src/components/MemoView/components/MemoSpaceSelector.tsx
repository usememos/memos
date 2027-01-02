import { Button, Menu } from "@usememos/ui";
import { ChevronDownIcon, XIcon } from "lucide-react";
import SpaceIcon from "@/components/SpaceIcon";
import { useReachability } from "@/hooks/useReachability";
import { useSpaces } from "@/hooks/useSpaceQueries";
import { extractSpaceUidFromName, getDuplicateSpaceTitles } from "@/lib/space-display";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import type { Space, Space_Icon } from "@/types/proto/api/space_service_pb";
import type { User } from "@/types/proto/api/user_service_pb";
import { useTranslate } from "@/utils/i18n";
import { useChangeMemoSpace } from "../hooks";

interface MemoSpaceSelectorProps {
  memo: Memo;
  user: User;
}

/** A card's Space shown as the control that changes it, with every joined Space as a choice. */
const MemoSpaceSelector = ({ memo, user }: MemoSpaceSelectorProps) => {
  const t = useTranslate();
  const { data: spaces = [], isPending, isError, refetch } = useSpaces(user.name);
  const unreachable = useReachability() === "unreachable";
  const { changeSpace, changing } = useChangeMemoSpace(memo);

  const duplicates = getDuplicateSpaceTitles(spaces);
  const spaceLabel = (space: Space) =>
    duplicates.has(space.title) ? `${space.title} (${extractSpaceUidFromName(space.name)})` : space.title;
  const currentSpace = spaces.find((space) => space.name === memo.space);
  const currentLabel = memo.space ? (currentSpace ? spaceLabel(currentSpace) : extractSpaceUidFromName(memo.space)) : undefined;
  const choices: { name: string; label: string; icon?: Space_Icon }[] = [
    ...(memo.space && !currentSpace ? [{ name: memo.space, label: currentLabel ?? "" }] : []),
    ...spaces.map((space) => ({ name: space.name, label: spaceLabel(space), icon: space.icon })),
  ];

  // No Space to move to, nothing to move out of, and nothing on its way: the control has no work.
  if (choices.length === 0 && !isPending && !isError) return null;

  const disabled = unreachable || changing;

  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        render={
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            className="max-w-32 sm:max-w-48"
            icon={<SpaceIcon icon={currentSpace?.icon} variant="inline" />}
            iconEnd={<ChevronDownIcon />}
            title={currentLabel ? `${t("space.current")}: ${currentLabel}` : t("space.add-to")}
          >
            {currentLabel ?? t("space.add-to")}
          </Button>
        }
      />
      <Menu.Popup align="end" aria-label={t("memo.batch.move")}>
        <Menu.RadioGroup value={memo.space ?? ""} onValueChange={(next) => void changeSpace(next || undefined)}>
          <Menu.GroupLabel>{t("space.spaces")}</Menu.GroupLabel>
          {choices.map((choice) => (
            <Menu.RadioItem key={choice.name} value={choice.name} closeOnClick icon={<SpaceIcon icon={choice.icon} variant="menu" />}>
              {choice.label}
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
        {isPending && <Menu.Item disabled>{t("space.loading")}</Menu.Item>}
        {isError && (
          <Menu.Item closeOnClick={false} onClick={() => void refetch()} shortcut={t("search.retry")}>
            <span className="text-mu-danger">{t("space.load-error")}</span>
          </Menu.Item>
        )}
        {memo.space && (
          <>
            <Menu.Separator />
            <Menu.Item icon={<XIcon />} closeOnClick onClick={() => void changeSpace(undefined)}>
              {t("memo.batch.remove")}
            </Menu.Item>
          </>
        )}
      </Menu.Popup>
    </Menu.Root>
  );
};

export default MemoSpaceSelector;
