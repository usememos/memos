import { useQueryClient } from "@tanstack/react-query";
import { Button, Menu, Separator, Tooltip } from "@usememos/ui";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronDownIcon,
  EllipsisIcon,
  EyeIcon,
  FolderInputIcon,
  HashIcon,
  SquareCheckBigIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { type ReactElement, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import ConfirmDialog from "@/components/ConfirmDialog";
import { applyMemoBatch, type MemoBatchAction } from "@/hooks/useMemoQueries";
import { useReachability } from "@/hooks/useReachability";
import { useSpaces } from "@/hooks/useSpaceQueries";
import type { OutboxItem } from "@/lib/offline/outbox";
import { showErrorToast, toast } from "@/lib/toast";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import { useTranslate } from "@/utils/i18n";
import { editTag, listWrittenTags } from "@/utils/tag-edit";
import MemoBatchEditDialog from "./MemoBatchEditDialog";
import MemoBatchTagDialog from "./MemoBatchTagDialog";
import { MemoSelectionContext, SelectedMemoNamesContext } from "./MemoSelectionContext";

type PendingAction = { action: MemoBatchAction["type"]; count: number };

interface Props {
  children: ReactNode;
  memos: Memo[];
  outbox: OutboxItem[];
  owner?: string;
  archived: boolean;
  scope: string;
}

export function MemoSelectionProvider({ children, memos, outbox, owner, archived, scope }: Props) {
  const [selection, setSelection] = useState<{ scope: string; names: Set<string> } | null>(null);
  const [pending, setPending] = useState<PendingAction>();
  const busy = !!pending;
  const [editing, setEditors] = useState(() => new Set<string>());
  const setEditing = useCallback((name: string, open: boolean) => {
    setEditors((previous) => {
      const next = new Set(previous);
      if (open) next.add(name);
      else next.delete(name);
      return next;
    });
  }, []);

  const eligible = useMemo(() => {
    // Loaded pages can overlap. Count and submit each memo once.
    const byName = new Map<string, Memo>();
    if (!owner) return byName;
    for (const memo of memos) {
      if (memo.creator === owner && !memo.parent && !editing.has(memo.name)) byName.set(memo.name, memo);
    }
    for (const item of outbox) byName.delete(item.memo.name);
    return byName;
  }, [memos, owner, editing, outbox]);
  if (selection && selection.scope !== scope) setSelection(null);
  const selecting = !!selection;
  const toggle = useCallback(
    (name: string) => {
      setSelection((current) => {
        const names = new Set(current?.names);
        if (names.has(name)) names.delete(name);
        else names.add(name);
        return { scope, names };
      });
    },
    [scope],
  );
  const value = useMemo(() => ({ eligible, selecting, toggle, busy, setEditing }), [eligible, selecting, toggle, busy, setEditing]);

  const changeSelection = (names: Set<string> | null) => {
    const next = names && { scope, names };
    // A batch can finish after the user changes filters.
    setSelection((current) => (current === selection ? next : current));
  };

  return (
    <MemoSelectionContext.Provider value={value}>
      <SelectedMemoNamesContext.Provider value={selection?.names ?? null}>{children}</SelectedMemoNamesContext.Provider>
      {owner && selection && (
        <SelectionBar
          owner={owner}
          archived={archived}
          memos={[...eligible.values()].filter(({ name }) => selection.names.has(name))}
          eligible={eligible}
          onChange={changeSelection}
          pending={pending}
          setPending={setPending}
        />
      )}
    </MemoSelectionContext.Provider>
  );
}

interface BarProps {
  owner: string;
  archived: boolean;
  memos: Memo[];
  eligible: ReadonlyMap<string, Memo>;
  onChange: (names: Set<string> | null) => void;
  pending?: PendingAction;
  setPending: (pending?: PendingAction) => void;
}

function SelectionBar({ owner, archived, memos, eligible, onChange, pending, setPending }: BarProps) {
  const client = useQueryClient();
  const t = useTranslate();
  const [dialog, setDialog] = useState<"delete" | "move" | "visibility" | "tags">();
  const { data: spaces = [], isError, refetch } = useSpaces(owner, { enabled: !archived });
  const selectedNames = () => memos.map(({ name }) => name);
  const count = pending?.count ?? memos.length;
  const selectedLabel = t("memo.batch.selected", { count });
  const busy = !!pending;
  const unreachable = useReachability() === "unreachable";
  const disabled = busy || !memos.length || unreachable;
  const action = archived ? "restore" : "archive";
  const label = t(archived ? "common.restore" : "common.archive");
  const Icon = archived ? ArchiveRestoreIcon : ArchiveIcon;

  useEffect(() => {
    if (busy || dialog) return;
    const exit = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest('[role="menu"], [role="dialog"], input, textarea, [contenteditable]'))
        return;
      onChange(null);
    };
    window.addEventListener("keydown", exit);
    return () => window.removeEventListener("keydown", exit);
  }, [busy, dialog, onChange]);

  // `undo` gives the batch that reverts the memos an operation changed. Without it, none is offered.
  const run = async (operation: MemoBatchAction, undo?: (names: string[]) => MemoBatchAction) => {
    if (disabled) return;
    const { type } = operation;
    setPending({ action: type, count });
    try {
      const { succeeded, failed, shareConflict } = await applyMemoBatch(client, owner, operation);
      onChange(failed.length ? new Set(failed) : null);
      const summary = t("memo.batch.failed", { count: failed.length });
      const failure = shareConflict ? `${summary} · ${t("memo.batch.revoke")}` : summary;
      if (!succeeded.length) {
        showErrorToast(failure);
        return;
      }
      const deleted = succeeded.length === 1 ? "message.deleted-successfully" : "memo.batch.deleted";
      const titles = {
        archive: "message.archived-successfully",
        restore: "message.restored-successfully",
        delete: deleted,
        update: "message.update-succeed",
        content: "message.update-succeed",
      } as const;
      const title = t(titles[type]);
      if (!undo) {
        if (failed.length) showErrorToast(`${title} · ${failure}`);
        else toast.add({ title, type: "success" });
        return;
      }
      // Keep both outcomes visible in one toast. Undo affects only the successful writes.
      const id = toast.add({
        title: failed.length ? `${title} (${succeeded.length}) · ${failure}` : title,
        type: failed.length ? "warning" : "success",
        timeout: failed.length ? 0 : 8000,
        actionProps: {
          children: t("memo.batch.undo"),
          onClick: async () => {
            toast.close(id);
            const result = await applyMemoBatch(client, owner, undo(succeeded));
            if (result.failed.length) showErrorToast(t("memo.batch.failed", { count: result.failed.length }));
          },
        },
      });
    } finally {
      setDialog(undefined);
      setPending(undefined);
    }
  };

  const editTags = (names: string[], tag: string, replacement: string | null) => {
    const edits = new Map<string, { before: string; after: string }>();
    const edit = (name: string, before: string) => {
      const after = editTag(before, tag, replacement);
      if (after !== null) edits.set(name, { before, after });
      return after;
    };
    // Undo puts the text back only where nothing else has changed it since.
    const revert = (name: string, content: string) => {
      const done = edits.get(name);
      return done?.after === content ? done.before : null;
    };
    return run({ type: "content", names, edit }, (succeeded) => ({ type: "content", names: succeeded, edit: revert }));
  };

  return (
    <>
      <div className="h-20" />
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-20 flex justify-center px-2 md:start-(--app-sidebar-width)">
        <div className="pointer-events-auto flex max-w-full items-center gap-1 rounded-mu-xl border border-mu-edge bg-mu-surface p-2 shadow-(--mu-menu-depth) max-[360px]:gap-0 max-[360px]:p-1.5">
          <Menu.Root modal={false}>
            <Menu.Trigger
              aria-label={selectedLabel}
              render={<Button variant="ghost" disabled={busy} iconEnd={<ChevronDownIcon />} className="min-w-0 shrink" />}
            >
              <span className="truncate tabular-nums max-[360px]:hidden">{selectedLabel}</span>
              <span className="hidden tabular-nums max-[360px]:inline">{count}</span>
            </Menu.Trigger>
            <Menu.Popup side="top" align="start">
              <Menu.Item icon={<SquareCheckBigIcon />} onClick={() => onChange(new Set(eligible.keys()))}>
                {t("memo.batch.select-loaded")} ({eligible.size})
              </Menu.Item>
              <Menu.Item icon={<SquareIcon />} disabled={!memos.length} onClick={() => onChange(new Set())}>
                {t("memo.batch.clear")}
              </Menu.Item>
            </Menu.Popup>
          </Menu.Root>
          <Separator orientation="vertical" className="mx-1 h-5 self-center" />
          <Button
            variant="primary"
            disabled={disabled}
            loading={pending?.action === action}
            loadingLabel={label}
            icon={<Icon className={archived ? "max-[360px]:hidden" : "max-[400px]:hidden"} />}
            onClick={() => run({ type: action, names: selectedNames() }, (names) => ({ type: archived ? "archive" : "restore", names }))}
          >
            {label}
          </Button>
          {!archived && (
            <Menu.Root modal={false}>
              <Menu.Trigger render={<Button variant="ghost" disabled={disabled} icon={<EllipsisIcon />} aria-label={t("common.more")} />} />
              <Menu.Popup side="top" align="end" aria-label={t("common.more")}>
                {(spaces.length > 0 || memos.some((memo) => memo.space)) && (
                  <Menu.Item icon={<FolderInputIcon />} onClick={() => setDialog("move")}>
                    {t("memo.batch.move")}
                  </Menu.Item>
                )}
                {isError && (
                  <Menu.Item closeOnClick={false} onClick={() => void refetch()} shortcut={t("search.retry")}>
                    {t("space.load-error")}
                  </Menu.Item>
                )}
                <Menu.Item icon={<EyeIcon />} onClick={() => setDialog("visibility")}>
                  {t("memo.batch.visibility")}
                </Menu.Item>
                {memos.some((memo) => listWrittenTags(memo.content).length > 0) && (
                  <Menu.Item icon={<HashIcon />} onClick={() => setDialog("tags")}>
                    {t("memo.batch.edit-tags")}
                  </Menu.Item>
                )}
              </Menu.Popup>
            </Menu.Root>
          )}
          <BarButton label={t("common.delete")} icon={<Trash2Icon />} disabled={disabled} onClick={() => setDialog("delete")} />
          <Separator orientation="vertical" className="mx-1 h-5 self-center" />
          <BarButton label={t("common.close")} icon={<XIcon />} disabled={busy} onClick={() => onChange(null)} />
        </div>
      </div>
      {(dialog === "move" || dialog === "visibility") && (
        <MemoBatchEditDialog
          moving={dialog === "move"}
          memos={memos}
          spaces={spaces}
          disabled={disabled}
          busy={busy}
          onClose={() => setDialog(undefined)}
          onApply={(updates) => run({ type: "update", updates })}
        />
      )}
      {dialog === "tags" && (
        <MemoBatchTagDialog memos={memos} disabled={disabled} busy={busy} onClose={() => setDialog(undefined)} onApply={editTags} />
      )}
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={(open) => !open && setDialog(undefined)}
        title={count === 1 ? t("memo.delete-confirm") : t("memo.batch.delete", { count })}
        description={t(count === 1 ? "memo.delete-confirm-description" : "memo.batch.delete-description")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        confirmVariant="danger"
        onConfirm={() => run({ type: "delete", names: selectedNames() })}
      />
    </>
  );
}

function BarButton({ label, icon, disabled, onClick }: { label: string; icon: ReactElement; disabled: boolean; onClick: () => void }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={<Button variant="ghost" disabled={disabled} icon={icon} aria-label={label} onClick={onClick} />} />
      <Tooltip.Popup>{label}</Tooltip.Popup>
    </Tooltip.Root>
  );
}
