import { Badge } from "@usememos/ui";
import { PlayIcon } from "lucide-react";
import BlurToggle from "@/components/BlurToggle";
import MotionPhotoPreview from "@/components/MotionPhotoPreview";
import VideoPoster from "@/components/VideoPoster";
import type { AttachmentLibraryMediaItem, AttachmentLibraryMonthGroup } from "@/hooks/useAttachmentLibrary";
import { cn } from "@/lib/utils";
import type { User } from "@/types/proto/api/user_service_pb";
import { useTranslate } from "@/utils/i18n";
import { formatMediaDuration } from "@/utils/media-metadata";
import {
  AttachmentCreator,
  AttachmentFilename,
  AttachmentMetadataLine,
  AttachmentOpenButton,
  AttachmentSourceChip,
} from "./AttachmentLibraryPrimitives";
import { useLibraryBlur } from "./useLibraryBlur";

interface AttachmentMediaGridProps {
  groups: AttachmentLibraryMonthGroup[];
  creators?: Map<string, User | undefined>;
  onPreview: (itemId: string) => void;
}

const AttachmentMediaCard = ({ item, creator, onPreview }: { item: AttachmentLibraryMediaItem; creator?: User; onPreview: () => void }) => {
  const t = useTranslate();
  const { ref, blur } = useLibraryBlur(item.memoName, item.previewItem.id);
  const videoDuration = item.attachments.map((attachment) => attachment.mediaMetadata?.details).find((details) => details?.case === "video")
    ?.value.durationSeconds;

  return (
    <article ref={ref} className="overflow-hidden rounded-[20px] border border-mu-line/60 bg-mu-canvas/90">
      <div className="relative overflow-hidden">
        <div inert={blur.hidden} className={cn(blur.hidden && "blur-xl")}>
          <div className="relative aspect-[5/4] overflow-hidden bg-mu-well/40">
            {item.kind === "video" ? (
              <>
                <VideoPoster
                  sourceUrl={item.sourceUrl}
                  posterUrl={item.posterUrl}
                  alt={item.filename}
                  className="h-full w-full object-cover"
                />
                <div className="absolute inset-0 bg-linear-to-t from-black/35 via-black/5 to-transparent" />
                <span
                  className={cn(
                    "absolute bottom-2.5 right-2.5 inline-flex h-8 items-center justify-center rounded-full bg-mu-canvas/85 text-mu-text backdrop-blur-sm",
                    videoDuration === undefined ? "w-8" : "gap-1.5 px-2.5 mu-label-sm tabular-nums",
                  )}
                >
                  <PlayIcon className="mu-icon-sm fill-current" />
                  {videoDuration !== undefined && <span>{formatMediaDuration(videoDuration)}</span>}
                </span>
              </>
            ) : item.kind === "motion" && !blur.hidden ? (
              <MotionPhotoPreview
                posterUrl={item.posterUrl}
                motionUrl={item.previewItem.kind === "motion" ? item.previewItem.motionUrl : item.sourceUrl}
                alt={item.filename}
                presentationTimestampUs={item.previewItem.kind === "motion" ? item.previewItem.presentationTimestampUs : undefined}
                containerClassName="h-full w-full"
                mediaClassName="h-full w-full object-cover"
                badgeClassName="left-3 top-3 z-10"
              />
            ) : (
              <img src={item.posterUrl} alt={item.filename} className="h-full w-full object-cover" loading="lazy" decoding="async" />
            )}
          </div>
        </div>
        <button
          type="button"
          className="absolute inset-0 cursor-pointer border border-transparent mu-focus"
          aria-label={blur.hidden ? t("attachment-preview.title") : item.filename}
          onClick={onPreview}
        />
      </div>

      <div className="flex flex-col gap-2 p-3">
        <div className="flex items-start justify-between gap-2">
          <AttachmentFilename filename={item.filename} hidden={blur.hidden} />
          {item.kind === "motion" && (
            <Badge size="xs" tone="outline">
              {t("attachment-library.labels.live")}
            </Badge>
          )}
        </div>

        <AttachmentMetadataLine
          className="min-w-0"
          items={[item.fileTypeLabel, item.createdLabel !== "—" ? item.createdLabel : undefined]}
        />
        <AttachmentCreator creatorName={item.primaryAttachment.creator} user={creator} />
        <div className="flex items-center justify-between gap-2">
          <AttachmentSourceChip memoName={item.memoName} />
          <div className="flex items-center">
            <BlurToggle blur={blur} />
            {!blur.hidden && <AttachmentOpenButton href={item.sourceUrl} />}
          </div>
        </div>
      </div>
    </article>
  );
};

const AttachmentMediaGrid = ({ groups, creators, onPreview }: AttachmentMediaGridProps) => {
  return (
    <div className="flex flex-col gap-6 sm:gap-8">
      {groups.map((group) => (
        <section key={group.key} className="space-y-2.5 sm:space-y-3">
          <div className="flex items-center gap-2.5">
            <div className="mu-label-sm uppercase tracking-[0.24em] text-mu-text-secondary">{group.label}</div>
            <div className="h-px flex-1 bg-mu-line/70" />
          </div>

          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
            {group.items.map((item) => (
              <AttachmentMediaCard
                key={item.id}
                item={item}
                creator={creators?.get(item.primaryAttachment.creator)}
                onPreview={() => onPreview(item.previewItem.id)}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
};

export default AttachmentMediaGrid;
