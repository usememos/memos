import { create } from "@bufbuild/protobuf";
import { FileIcon } from "lucide-react";
import { useMemo } from "react";
import { MemoContentView } from "@/components/MemoEditor/view/MemoContentView";
import { visible } from "@/lib/memo-blur";
import { extractMemoIdFromName } from "@/lib/resource-names";
import { cn } from "@/lib/utils";
import type { Attachment } from "@/types/proto/api/attachment_service_pb";
import { MemoSchema } from "@/types/proto/api/memo_service_pb";
import type { User } from "@/types/proto/api/user_service_pb";
import { getAttachmentType, isMotionAttachment } from "@/utils/attachment";
import { useTranslate } from "@/utils/i18n";
import { filterInlineManagedAttachments } from "@/utils/managed-attachment";
import { buildAttachmentVisualItems, countLogicalAttachmentItems } from "@/utils/media-item";
import { MemoViewContext, type MemoViewContextValue } from "../MemoView/MemoViewContext";

interface MemoPreviewProps {
  content: string;
  attachments: Attachment[];
  name?: string;
  compact?: boolean;
  className?: string;
  creator?: User;
  showCreator?: boolean;
  showMemoId?: boolean;
  truncate?: boolean;
  blurred?: boolean;
}

const STUB_CONTEXT: MemoViewContextValue = {
  memo: create(MemoSchema),
  creator: undefined,
  currentUser: undefined,
  parentPage: "/",
  cardWidth: 0,
  isArchived: false,
  readonly: true,
  pending: undefined,
  blur: visible,
  isEditing: false,
  openEditor: () => {},
  closeEditor: () => {},
  onEditorFocusModeChange: () => {},
  openShareImage: () => {},
  openPreview: () => {},
};

const AttachmentThumbnails = ({ attachments }: { attachments: Attachment[] }) => {
  const t = useTranslate();
  const visualAttachments = attachments.filter(
    (attachment) =>
      getAttachmentType(attachment) === "image/*" || getAttachmentType(attachment) === "video/*" || isMotionAttachment(attachment),
  );
  const items = buildAttachmentVisualItems(visualAttachments);
  const images = items.filter((item) => item.kind === "image" || item.kind === "motion");
  const others = items.filter((item) => item.kind === "video");

  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      {images.map((item) => (
        <div key={item.id} className="relative">
          <img
            src={item.posterUrl}
            alt={item.filename}
            className="w-10 h-10 rounded border border-mu-line object-cover bg-mu-well/40"
            loading="lazy"
            decoding="async"
          />
          {item.kind === "motion" && (
            <span className="absolute left-1 top-1 rounded bg-black/70 px-1 py-0.5 text-[8px] font-medium uppercase leading-none text-white">
              {t("attachment-library.labels.live")}
            </span>
          )}
        </div>
      ))}
      {others.map((item) => (
        <div key={item.id} className="flex items-center gap-1 mu-caption text-mu-text-secondary">
          <FileIcon className="mu-icon-xs shrink-0" />
          <span className="truncate max-w-[80px]">{item.filename}</span>
        </div>
      ))}
    </div>
  );
};

const PreviewMeta = ({
  creator,
  showCreator,
  memoName,
  showMemoId,
}: {
  creator?: User;
  showCreator?: boolean;
  memoName?: string;
  showMemoId?: boolean;
}) => {
  const creatorName = creator?.displayName || creator?.username;
  const memoId = showMemoId && memoName ? extractMemoIdFromName(memoName).slice(0, 6) : undefined;

  if (!creatorName && !memoId) {
    return null;
  }

  return (
    <div className="flex min-w-0 shrink-0 items-center gap-1.5 mu-caption text-mu-text-secondary">
      {showMemoId && memoId && <span className="shrink-0 font-mono mu-caption text-mu-text-secondary/60">{memoId}</span>}
      {showCreator && creatorName && <span className="max-w-32 truncate mu-label-sm">{creatorName}</span>}
    </div>
  );
};

const MemoPreview = ({
  content,
  attachments,
  name,
  compact = true,
  className,
  creator,
  showCreator = false,
  showMemoId = false,
  truncate = false,
  blurred = false,
}: MemoPreviewProps) => {
  const t = useTranslate();
  const hasContent = content.trim().length > 0;
  const attachmentOnlyItems = useMemo(() => filterInlineManagedAttachments(content, attachments), [content, attachments]);
  const hasAttachments = attachmentOnlyItems.length > 0;
  const showMeta = showCreator || showMemoId;

  if (!hasContent && !hasAttachments) {
    return null;
  }

  const meta = <PreviewMeta creator={creator} showCreator={showCreator} memoName={name} showMemoId={showMemoId} />;
  const contentNode = truncate ? (
    hasContent ? (
      <div className="min-w-0 truncate mu-caption text-mu-text-secondary">{content}</div>
    ) : hasAttachments ? null : (
      <div className="min-w-0 truncate mu-caption text-mu-text-secondary">{t("common.no-content")}</div>
    )
  ) : (
    // Previews are inert (pointer-events-none), so a static CSS bound replaces the
    // interactive clamp a full memo card gets.
    hasContent && (
      <div className="max-h-36 w-full overflow-hidden">
        <MemoContentView content={content} attachments={attachments} compact={compact} />
      </div>
    )
  );

  return (
    <MemoViewContext.Provider value={STUB_CONTEXT}>
      <div
        className={cn("pointer-events-none", truncate ? "flex items-center gap-2 min-w-0 leading-tight" : "flex flex-col gap-1", className)}
      >
        {showMeta && meta}
        <div inert={blurred} className={cn(truncate ? "flex items-center gap-2 min-w-0" : "flex flex-col gap-1", blurred && "blur-sm")}>
          {contentNode}
          {hasAttachments &&
            (truncate ? (
              <div className="inline-flex shrink-0 items-center justify-center gap-0.5 text-mu-text-secondary">
                <FileIcon className="mu-icon-xs inline-block" />
                <span className="mu-caption tabular-nums">{countLogicalAttachmentItems(attachmentOnlyItems)}</span>
              </div>
            ) : (
              <AttachmentThumbnails attachments={attachmentOnlyItems} />
            ))}
        </div>
      </div>
    </MemoViewContext.Provider>
  );
};

export default MemoPreview;
