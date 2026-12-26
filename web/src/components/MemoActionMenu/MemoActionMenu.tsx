import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { Button, Menu, menuClasses, Tooltip } from "@usememos/ui";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowUpRightIcon,
  BookmarkMinusIcon,
  BookmarkPlusIcon,
  CheckCheckIcon,
  CircleCheckIcon,
  CloudOffIcon,
  CopyIcon,
  Edit3Icon,
  EllipsisIcon,
  EyeIcon,
  EyeOffIcon,
  FileTextIcon,
  LinkIcon,
  ListRestartIcon,
  TrashIcon,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import ConfirmDialog from "@/components/ConfirmDialog";
import { useSpaceHomeAction } from "@/contexts/SpaceContext";
import { useReachability } from "@/hooks/useReachability";
import { State } from "@/types/proto/api/common_pb";
import { useTranslate } from "@/utils/i18n";
import { createMemoNavigationState } from "../MemoView/navigation";
import { useMemoActionHandlers } from "./hooks";
import type { MemoActionMenuProps } from "./types";
import { useMemoContextMenu } from "./useMemoContextMenu";

/**
 * Group editing and task actions first, then Pin and Archive. Select, Open and
 * Copy leave the memo unchanged. Delete stays last in its own group.
 * A memo's Space is changed in the editor, not here; the whole Space can be hidden
 * from Home, and shown again from inside it. An archived memo offers
 * Select, Restore and Delete, and a viewer only Open and Copy.
 */
/** The open link is a real link, so its row takes the package's menu row classes. */
const MENU_ROW_CLASSES = menuClasses();

const MemoActionMenu = (props: MemoActionMenuProps) => {
  const { memo, parentPage, readonly } = props;
  const t = useTranslate();
  // Changing a saved memo needs the server. While the app is offline those actions stay in
  // place, disabled, and a note at the foot of the menu says why; hiding them would look like
  // a bug. The note is at the foot because it is about the menu, not about its first item.
  const unreachable = useReachability() === "unreachable";
  const pausedNote = unreachable ? (
    <>
      <Menu.Separator />
      <p className="flex max-w-56 items-start gap-1.5 px-2 py-1.5 mu-caption text-mu-text-secondary">
        <CloudOffIcon aria-hidden="true" className="mu-icon-xs mt-0.5 shrink-0" />
        <span>{t("offline.paused-actions")}</span>
      </p>
    </>
  ) : null;
  const { open, onOpenChange, anchor } = useMemoContextMenu(props.cardRef);

  const spaceHomeAction = useSpaceHomeAction(memo.space);

  // Dialog state
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  // Derived state
  const isComment = Boolean(memo.parent);
  const isArchived = memo.state === State.ARCHIVED;
  const hasTaskList = Boolean(memo.property?.hasTaskList);
  const hasOpenTasks = Boolean(memo.property?.hasIncompleteTasks);

  // Action handlers
  const {
    isInMemoDetailPage,
    handleTogglePinMemoBtnClick,
    handleEditMemoClick,
    handleToggleMemoStatusClick,
    handleSpaceHomeAction,
    handleCopyLink,
    handleCopyContent,
    handleCheckAllTaskListItemsClick,
    handleUncheckAllTaskListItemsClick,
    handleDeleteMemoClick,
    confirmDeleteMemo,
  } = useMemoActionHandlers({
    memo,
    parentPage,
    onEdit: props.onEdit,
    setDeleteDialogOpen,
  });

  // A comment opens in the context of its parent memo, never on its own.
  const openItem = !isComment && !isInMemoDetailPage && (
    <MenuPrimitive.LinkItem
      closeOnClick
      className={MENU_ROW_CLASSES.item}
      render={
        <Link to={`/${memo.name}`} state={parentPage !== undefined ? createMemoNavigationState(parentPage) : undefined} viewTransition />
      }
    >
      <ArrowUpRightIcon className="mu-icon" />
      <span className={MENU_ROW_CLASSES.label}>{t("common.open")}</span>
    </MenuPrimitive.LinkItem>
  );

  const copySubmenu = (
    <Menu.SubmenuRoot>
      <Menu.SubmenuTrigger icon={<CopyIcon />}>{t("common.copy")}</Menu.SubmenuTrigger>
      <Menu.Popup>
        <Menu.Item onClick={handleCopyLink} icon={<LinkIcon />}>
          {t("memo.copy-link")}
        </Menu.Item>
        <Menu.Item onClick={handleCopyContent} icon={<FileTextIcon />}>
          {t("memo.copy-content")}
        </Menu.Item>
      </Menu.Popup>
    </Menu.SubmenuRoot>
  );

  const selectItem = props.onSelect && !isComment && (
    <Menu.Item onClick={props.onSelect} icon={<CircleCheckIcon />} disabled={unreachable}>
      {t("memo.batch.select")}
    </Menu.Item>
  );

  const deleteItem = (
    <Menu.Item onClick={handleDeleteMemoClick} icon={<TrashIcon />} danger disabled={unreachable}>
      {t("common.delete")}
    </Menu.Item>
  );

  const renderItems = () => {
    if (readonly) {
      return (
        <>
          {openItem}
          {copySubmenu}
        </>
      );
    }

    if (isArchived) {
      return (
        <>
          {selectItem}
          <Menu.Item onClick={handleToggleMemoStatusClick} icon={<ArchiveRestoreIcon />} disabled={unreachable}>
            {t("common.restore")}
          </Menu.Item>
          <Menu.Separator />
          {deleteItem}
          {pausedNote}
        </>
      );
    }

    return (
      <>
        <Menu.Item onClick={handleEditMemoClick} icon={<Edit3Icon />} disabled={unreachable}>
          {t("common.edit")}
        </Menu.Item>
        {/* One task action at a time: finish the open tasks, or reset a finished list. */}
        {hasTaskList &&
          (hasOpenTasks ? (
            <Menu.Item onClick={handleCheckAllTaskListItemsClick} icon={<CheckCheckIcon />} disabled={unreachable}>
              {t("memo.task-actions.check-all")}
            </Menu.Item>
          ) : (
            <Menu.Item onClick={handleUncheckAllTaskListItemsClick} icon={<ListRestartIcon />} disabled={unreachable}>
              {t("memo.task-actions.uncheck-all")}
            </Menu.Item>
          ))}

        {/* A comment has no place of its own to pin or archive; it lives under its parent. */}
        {!isComment && (
          <>
            <Menu.Separator />
            <Menu.Item
              onClick={handleTogglePinMemoBtnClick}
              icon={memo.pinned ? <BookmarkMinusIcon /> : <BookmarkPlusIcon />}
              disabled={unreachable}
            >
              {memo.pinned ? t("common.unpin") : t("common.pin")}
            </Menu.Item>
            <Menu.Item onClick={handleToggleMemoStatusClick} icon={<ArchiveIcon />} disabled={unreachable}>
              {t("common.archive")}
            </Menu.Item>
            {/* Kept in this browser, so it works offline too. */}
            {spaceHomeAction && (
              <Menu.Item
                onClick={() => handleSpaceHomeAction(spaceHomeAction.space, spaceHomeAction.hide)}
                icon={spaceHomeAction.hide ? <EyeOffIcon /> : <EyeIcon />}
              >
                {t(spaceHomeAction.hide ? "memo.hide-space-from-home" : "memo.show-space-on-home", { space: spaceHomeAction.space.title })}
              </Menu.Item>
            )}
          </>
        )}

        <Menu.Separator />
        {selectItem}
        {openItem}
        {copySubmenu}

        <Menu.Separator />
        {deleteItem}
        {pausedNote}
      </>
    );
  };

  return (
    <Menu.Root modal={false} open={open} onOpenChange={onOpenChange}>
      <Tooltip.Root>
        <Tooltip.Trigger
          render={<Menu.Trigger render={<Button variant="ghost" size="sm" aria-label={t("common.more")} icon={<EllipsisIcon />} />} />}
        />
        <Tooltip.Popup>{t("common.more")}</Tooltip.Popup>
      </Tooltip.Root>
      <Menu.Popup anchor={anchor} align={anchor ? "start" : "end"} finalFocus={anchor ? false : undefined} aria-label={t("common.more")}>
        {renderItems()}
      </Menu.Popup>

      {/* Delete confirmation dialog */}
      <ConfirmDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        title={t("memo.delete-confirm")}
        confirmLabel={t("common.delete")}
        description={t("memo.delete-confirm-description")}
        cancelLabel={t("common.cancel")}
        onConfirm={confirmDeleteMemo}
        confirmVariant="danger"
      />
    </Menu.Root>
  );
};

export default MemoActionMenu;
