import { useQueryClient } from "@tanstack/react-query";
import { Button, Menu, Separator, Tooltip } from "@usememos/ui";
import { ArchiveIcon, ArchiveRestoreIcon, ChevronDownIcon, SquareCheckBigIcon, SquareIcon, Trash2Icon, XIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import ConfirmDialog from "@/components/ConfirmDialog";
import { applyMemoBatch, type MemoBatchAction } from "@/hooks/useMemoQueries";
import { useReachability } from "@/hooks/useReachability";
import type { OutboxItem } from "@/lib/offline/outbox";
import { showErrorToast, toast } from "@/lib/toast";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import { useTranslate } from "@/utils/i18n";
import { MemoSelectionContext, SelectedMemoNamesContext } from "./MemoSelectionContext";

type PendingAction = { action: MemoBatchAction; count: number };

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
    const names = new Set<string>();
    if (!owner) return names;
    for (const memo of memos) {
      if (memo.creator === owner && !memo.parent && !editing.has(memo.name)) names.add(memo.name);
    }
    for (const item of outbox) names.delete(item.memo.name);
    return names;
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
          names={[...selection.names].filter((name) => eligible.has(name))}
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
  names: string[];
  eligible: Set<string>;
  onChange: (names: Set<string> | null) => void;
  pending?: PendingAction;
  setPending: (pending?: PendingAction) => void;
}

function SelectionBar({ owner, archived, names, eligible, onChange, pending, setPending }: BarProps) {
  const client = useQueryClient();
  const t = useTranslate();
  const [deleting, setDeleting] = useState(false);
  const count = pending?.count ?? names.length;
  const busy = !!pending;
  const unreachable = useReachability() === "unreachable";
  const disabled = busy || !names.length || unreachable;
  const action = archived ? "restore" : "archive";
  const label = t(archived ? "common.restore" : "common.archive");
  const Icon = archived ? ArchiveRestoreIcon : ArchiveIcon;

  useEffect(() => {
    if (busy || deleting) return;
    const exit = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest('[role="menu"], [role="dialog"], input, textarea, [contenteditable]'))
        return;
      onChange(null);
    };
    window.addEventListener("keydown", exit);
    return () => window.removeEventListener("keydown", exit);
  }, [busy, deleting, onChange]);

  const run = async (operation: MemoBatchAction) => {
    if (disabled) return;
    setPending({ action: operation, count });
    try {
      const { succeeded, failed } = await applyMemoBatch(client, owner, names, operation);
      onChange(failed.length ? new Set(failed) : null);
      const failure = t("memo.batch.failed", { count: failed.length });
      if (!succeeded.length) {
        showErrorToast(failure);
        return;
      }
      if (operation === "delete") {
        const title = t(succeeded.length === 1 ? "message.deleted-successfully" : "memo.batch.deleted");
        if (failed.length) showErrorToast(`${title} · ${failure}`);
        else toast.add({ title, type: "success" });
        return;
      }
      // Keep both outcomes visible in one toast. Undo affects only the successful writes.
      const title = t(operation === "archive" ? "message.archived-successfully" : "message.restored-successfully");
      const id = toast.add({
        title: failed.length ? `${title} (${succeeded.length}) · ${failure}` : title,
        type: failed.length ? "warning" : "success",
        timeout: failed.length ? 0 : 8000,
        actionProps: {
          children: t("memo.batch.undo"),
          onClick: async () => {
            toast.close(id);
            const result = await applyMemoBatch(client, owner, succeeded, operation === "archive" ? "restore" : "archive");
            if (result.failed.length) showErrorToast(t("memo.batch.failed", { count: result.failed.length }));
          },
        },
      });
    } finally {
      setPending(undefined);
    }
  };

  return (
    <>
      <div className="h-20" />
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-20 flex justify-center px-2 md:start-(--app-sidebar-width)">
        <div className="pointer-events-auto flex max-w-full items-center gap-1 rounded-mu-xl border border-mu-edge bg-mu-surface p-2 shadow-(--mu-menu-depth) max-[360px]:gap-0 max-[360px]:p-1.5">
          <Menu.Root modal={false}>
            <Menu.Trigger render={<Button variant="ghost" disabled={busy} iconEnd={<ChevronDownIcon />} className="min-w-0 shrink" />}>
              <span className="truncate tabular-nums">{t("memo.batch.selected", { count })}</span>
            </Menu.Trigger>
            <Menu.Popup side="top" align="start">
              <Menu.Item icon={<SquareCheckBigIcon />} onClick={() => onChange(new Set(eligible))}>
                {t("memo.batch.select-loaded")} ({eligible.size})
              </Menu.Item>
              <Menu.Item icon={<SquareIcon />} disabled={!names.length} onClick={() => onChange(new Set())}>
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
            icon={<Icon className="max-[360px]:hidden" />}
            onClick={() => run(action)}
          >
            {label}
          </Button>
          <BarButton label={t("common.delete")} icon={<Trash2Icon />} disabled={disabled} onClick={() => setDeleting(true)} />
          <Separator orientation="vertical" className="mx-1 h-5 self-center" />
          <BarButton label={t("common.close")} icon={<XIcon />} disabled={busy} onClick={() => onChange(null)} />
        </div>
      </div>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={count === 1 ? t("memo.delete-confirm") : t("memo.batch.delete", { count })}
        description={t(count === 1 ? "memo.delete-confirm-description" : "memo.batch.delete-description")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        confirmVariant="danger"
        onConfirm={() => run("delete")}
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
