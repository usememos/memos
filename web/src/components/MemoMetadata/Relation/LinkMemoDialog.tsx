import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Dialog, Input } from "@usememos/ui";
import { LinkIcon } from "lucide-react";
import type { KeyboardEvent, MouseEvent } from "react";
import { MemoPreview } from "@/components/MemoPreview";
import { useMemoBlurs } from "@/contexts/MemoBlurContext";
import i18n from "@/i18n";
import { cn } from "@/lib/utils";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import { useTranslate } from "@/utils/i18n";

interface LinkMemoDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  searchText: string;
  onSearchChange: (text: string) => void;
  filteredMemos: Memo[];
  isFetching: boolean;
  onSelectMemo: (memo: Memo) => void;
  isAlreadyLinked: (memoName: string) => boolean;
}

export const LinkMemoDialog = ({
  open,
  onOpenChange,
  searchText,
  onSearchChange,
  filteredMemos,
  isFetching,
  onSelectMemo,
  isAlreadyLinked,
}: LinkMemoDialogProps) => {
  const t = useTranslate();
  const blurs = useMemoBlurs(filteredMemos);

  const handleRowClick = (event: MouseEvent<HTMLDivElement>, memo: Memo) => {
    // Enter on a link inside the preview fires a click that bubbles here; it opens the link, not the row.
    if ((event.target as Element).closest("a, button")) return;
    onSelectMemo(memo);
  };

  const handleRowKeyDown = (event: KeyboardEvent<HTMLDivElement>, memo: Memo) => {
    // A key pressed on something inside the preview belongs to that element, not to the row.
    if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    onSelectMemo(memo);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Popup variant="bare" sheet={false} className="w-md">
        <Dialog.Title className="mu-visually-hidden">{t("tooltip.link-memo")}</Dialog.Title>
        <Dialog.Description className="mu-visually-hidden">{t("tooltip.link-memo-description")}</Dialog.Description>
        <div className="flex flex-col">
          <div className="p-3">
            <Input
              aria-label={t("reference.search-placeholder")}
              placeholder={t("reference.search-placeholder")}
              value={searchText}
              onChange={(e) => onSearchChange(e.target.value)}
              autoFocus
            />
          </div>
          <div className="border-t border-mu-line" />
          <div className="max-h-[320px] overflow-y-auto">
            {filteredMemos.length === 0 ? (
              <div className="py-8 text-center mu-body text-mu-text-secondary">
                {isFetching ? t("editor.blocks.loading") : t("reference.no-memos-found")}
              </div>
            ) : (
              filteredMemos.map((memo) => {
                const alreadyLinked = isAlreadyLinked(memo.name);
                return (
                  // A row is a div, not a <button>: the preview inside it holds block content.
                  <div
                    key={memo.name}
                    role="button"
                    tabIndex={alreadyLinked ? -1 : 0}
                    aria-disabled={alreadyLinked || undefined}
                    className={cn(
                      "flex cursor-pointer items-start border-b border-mu-line last:border-b-0 px-3 py-2.5 hover:bg-mu-hover/50 transition-colors",
                      "focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-mu-focus",
                      alreadyLinked && "opacity-40 cursor-default",
                    )}
                    onClick={(event) => !alreadyLinked && handleRowClick(event, memo)}
                    onKeyDown={(event) => !alreadyLinked && handleRowKeyDown(event, memo)}
                  >
                    <div className="w-full flex flex-col gap-1">
                      <div className="flex items-center gap-1.5 mu-body text-mu-text-secondary select-none">
                        {alreadyLinked && <LinkIcon className="mu-icon-xs shrink-0" />}
                        <span>{memo.createTime && timestampDate(memo.createTime).toLocaleString(i18n.language)}</span>
                      </div>
                      <MemoPreview
                        blurred={blurs.get(memo.name)?.hidden}
                        name={memo.name}
                        content={memo.content}
                        attachments={memo.attachments}
                        showMemoId
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </Dialog.Popup>
    </Dialog.Root>
  );
};
