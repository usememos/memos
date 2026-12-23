import { Button, List } from "@usememos/ui";
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon, ChevronRightIcon, UsersIcon } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import SpaceIcon from "@/components/SpaceIcon";
import { useReorderSpaces } from "@/hooks/useSpaceQueries";
import { handleError } from "@/lib/error";
import { extractSpaceUidFromName, getDuplicateSpaceTitles, orderSpacesByName } from "@/lib/space-display";
import { showErrorToast } from "@/lib/toast";
import { type Space, type SpaceInvitation, SpaceMember_Role } from "@/types/proto/api/space_service_pb";
import { useTranslate } from "@/utils/i18n";

interface Props {
  viewerName: string;
  spaces: Space[];
  invitations: SpaceInvitation[];
  onOpen: (name: string) => void;
  children: ReactNode;
}

const SpaceIdentity = ({ space, uid }: { space: Space; uid: string }) => {
  const t = useTranslate();
  const role = space.currentUserRole === SpaceMember_Role.ADMIN ? t("setting.spaces.space-admin") : t("setting.spaces.space-user");
  const members =
    space.memberCount === 1
      ? t("setting.spaces.member-count", { count: space.memberCount })
      : t("setting.spaces.members-count", { count: space.memberCount });

  return (
    <>
      <SpaceIcon icon={space.icon} variant="row" />
      <span className="@container flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-0.5">
        <span className="truncate mu-label" title={space.title}>
          {space.title}
        </span>
        <span className="flex items-center gap-1 mu-caption text-mu-text-secondary tabular-nums" title={`${role} · ${members}`}>
          <span className="truncate">{role}</span>
          <span className="shrink-0 @max-[10.5rem]:hidden">· {members}</span>
          <span className="hidden shrink-0 items-center gap-1 @max-[10.5rem]:flex">
            <UsersIcon className="mu-icon-xs" />
            {space.memberCount}
          </span>
        </span>
        {uid && (
          <span className="mu-caption font-mono text-mu-text-secondary [overflow-wrap:anywhere]" dir="ltr" title={uid}>
            {uid}
          </span>
        )}
      </span>
    </>
  );
};

const JoinedSpacesList = ({ viewerName, spaces, invitations, onOpen, children }: Props) => {
  const t = useTranslate();
  const reorder = useReorderSpaces(viewerName);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const reorderButton = useRef<HTMLElement>(null);
  const firstMove = useRef<HTMLElement>(null);
  const movedButton = useRef<HTMLElement>(null);
  const canReorder = spaces.length > 1;
  if (draft && !canReorder) {
    setDraft(null);
    setAnnouncement("");
  }

  const ordered = draft ? orderSpacesByName(spaces, draft) : spaces;
  const changed = ordered.some((space, index) => space.name !== spaces[index].name);
  const duplicateTitles = getDuplicateSpaceTitles([...spaces, ...invitations.flatMap(({ space }) => (space ? [space] : []))]);

  // Moving a keyed row can detach the focused button. Keep the same action under the keyboard.
  useLayoutEffect(() => {
    if (!draft) return;
    const button = movedButton.current ?? firstMove.current;
    button?.focus({ preventScroll: true });
    button?.scrollIntoView?.({ block: "nearest" });
    movedButton.current = null;
  }, [draft]);

  const move = (index: number, direction: -1 | 1, button: HTMLElement, label: string) => {
    const target = index + direction;
    const names = ordered.map((space) => space.name);
    [names[index], names[target]] = [names[target], names[index]];
    movedButton.current = button;
    setDraft(names);
    setAnnouncement(`${label}, ${target + 1} / ${names.length}`);
  };

  const finish = () => {
    setDraft(null);
    setAnnouncement("");
    requestAnimationFrame(() => reorderButton.current?.focus());
  };

  const save = async () => {
    try {
      await reorder.mutateAsync(ordered.map((space) => space.name));
      finish();
    } catch (error) {
      handleError(error, showErrorToast, { context: "Reorder spaces" });
    }
  };

  return (
    <section
      aria-labelledby="your-spaces-heading"
      className="space-y-2"
      onKeyDown={(event) => {
        if (event.key === "Escape" && draft && !reorder.isPending) {
          event.stopPropagation();
          finish();
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex items-baseline gap-2">
          <h4 id="your-spaces-heading" className="mu-label">
            {t("setting.spaces.your-spaces")}
          </h4>
          {spaces.length > 0 && <span className="mu-caption text-mu-text-secondary tabular-nums">({spaces.length})</span>}
        </div>
        {draft ? (
          <div className="ms-auto flex items-center gap-1">
            <Button variant="ghost" size="sm" disabled={reorder.isPending} onClick={finish}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" size="sm" loading={reorder.isPending} disabled={!changed} onClick={save}>
              {t("common.save")}
            </Button>
          </div>
        ) : canReorder ? (
          <Button
            ref={reorderButton}
            variant="ghost"
            size="sm"
            className="ms-auto"
            icon={<ArrowUpDownIcon />}
            onClick={() => setDraft(spaces.map((space) => space.name))}
          >
            {t("setting.spaces.reorder")}
          </Button>
        ) : null}
      </div>
      <div className="mu-visually-hidden" role="status">
        {announcement}
      </div>
      {spaces.length === 0 ? (
        children
      ) : (
        <List.Root aria-labelledby="your-spaces-heading">
          {ordered.map((space, index) => {
            const uid = duplicateTitles.has(space.title) ? extractSpaceUidFromName(space.name) : "";
            const label = uid ? `${space.title} (${uid})` : space.title;
            const identity = <SpaceIdentity space={space} uid={uid} />;

            return (
              <List.Item key={space.name}>
                {draft ? (
                  <div className="flex items-center gap-1.5 sm:gap-3">
                    {identity}
                    <div className="flex shrink-0 gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<ArrowUpIcon />}
                        aria-label={`${t("common.move-up")}: ${label}`}
                        focusableWhenDisabled
                        disabled={index === 0 || reorder.isPending}
                        onClick={(event) => move(index, -1, event.currentTarget, label)}
                      />
                      <Button
                        ref={index === 0 ? firstMove : undefined}
                        variant="ghost"
                        size="sm"
                        icon={<ArrowDownIcon />}
                        aria-label={`${t("common.move-down")}: ${label}`}
                        focusableWhenDisabled
                        disabled={index === ordered.length - 1 || reorder.isPending}
                        onClick={(event) => move(index, 1, event.currentTarget, label)}
                      />
                    </div>
                  </div>
                ) : (
                  <List.ItemButton
                    aria-label={t("setting.spaces.manage-space", { space: label })}
                    onClick={() => onOpen(space.name)}
                    className="gap-1.5 sm:gap-3"
                  >
                    {identity}
                    <ChevronRightIcon className="mu-icon text-mu-text-secondary rtl:rotate-180" />
                  </List.ItemButton>
                )}
              </List.Item>
            );
          })}
        </List.Root>
      )}
    </section>
  );
};

export default JoinedSpacesList;
