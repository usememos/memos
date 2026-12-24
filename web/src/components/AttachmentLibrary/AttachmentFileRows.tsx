import { FileAudioIcon, FileIcon, PlayIcon } from "lucide-react";
import BlurToggle from "@/components/BlurToggle";
import AudioAttachmentItem from "@/components/MemoMetadata/Attachment/AudioAttachmentItem";
import VideoPoster from "@/components/VideoPoster";
import type { AttachmentLibraryListItem } from "@/hooks/useAttachmentLibrary";
import { cn } from "@/lib/utils";
import type { User } from "@/types/proto/api/user_service_pb";
import { getAttachmentThumbnailUrl, getAttachmentType, isMotionAttachment } from "@/utils/attachment";
import {
  AttachmentCreator,
  AttachmentFilename,
  AttachmentMetadataLine,
  AttachmentOpenButton,
  AttachmentSourceChip,
} from "./AttachmentLibraryPrimitives";
import { useLibraryBlur } from "./useLibraryBlur";

type AttachmentCreators = Map<string, User | undefined>;

const AttachmentThumb = ({ item, className }: { item: AttachmentLibraryListItem; className?: string }) => {
  const type = getAttachmentType(item.attachment);
  const isMotion = isMotionAttachment(item.attachment);

  if (type === "image/*" || isMotion) {
    return (
      <div className={cn("overflow-hidden rounded-mu-xl bg-mu-well/35", className)}>
        <img
          src={getAttachmentThumbnailUrl(item.attachment)}
          alt={item.attachment.filename}
          className="h-full w-full object-cover"
          loading="lazy"
          decoding="async"
        />
      </div>
    );
  }

  if (type === "video/*") {
    return (
      <div className={cn("relative overflow-hidden rounded-mu-xl bg-mu-well/35", className)}>
        <VideoPoster sourceUrl={item.sourceUrl} alt={item.attachment.filename} className="h-full w-full object-cover" />
        <span className="absolute bottom-2 right-2 inline-flex h-7 w-7 items-center justify-center rounded-full bg-mu-canvas/85 text-mu-text">
          <PlayIcon className="mu-icon-sm fill-current" />
        </span>
      </div>
    );
  }

  return (
    <div className={cn("flex items-center justify-center rounded-mu-xl bg-mu-well/45 text-mu-text-secondary", className)}>
      {type === "audio/*" ? <FileAudioIcon className="mu-icon h-5 w-5" /> : <FileIcon className="mu-icon h-5 w-5" />}
    </div>
  );
};

interface FileRowsProps {
  items: AttachmentLibraryListItem[];
  creators?: AttachmentCreators;
}

function AttachmentFileRow({ item, creator, audio }: { item: AttachmentLibraryListItem; creator?: User; audio: boolean }) {
  const { attachment, memoName, sourceUrl } = item;
  const { ref, blur } = useLibraryBlur(memoName, attachment.name);
  const showPlayer = audio && !blur.hidden;

  return (
    <article ref={ref} className={cn("rounded-[18px] border border-mu-line/60 bg-mu-canvas/90", audio ? "p-2.5" : "p-3")}>
      {showPlayer && (
        <AudioAttachmentItem
          filename={attachment.filename}
          sourceUrl={sourceUrl}
          mimeType={attachment.type}
          size={Number(attachment.size)}
        />
      )}
      <div className={cn("flex items-center gap-2.5", showPlayer && "mt-2.5 border-t border-mu-line/60 px-0.5 pt-2.5")}>
        {!showPlayer && <AttachmentThumb item={item} className="h-10 w-10 shrink-0" />}
        <div className="min-w-0 flex-1">
          {!showPlayer && <AttachmentFilename filename={attachment.filename} hidden={blur.hidden} />}
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
            <AttachmentMetadataLine
              className="min-w-0 max-w-full"
              items={audio ? [item.createdLabel] : [item.fileTypeLabel, item.fileSizeLabel, item.createdLabel]}
            />
            <AttachmentCreator creatorName={attachment.creator} user={creator} />
            <AttachmentSourceChip memoName={memoName} />
          </div>
        </div>
        <BlurToggle blur={blur} />
        {!blur.hidden && <AttachmentOpenButton href={sourceUrl} />}
      </div>
    </article>
  );
}

export const AttachmentFileRows = ({ items, creators, audio = false }: FileRowsProps & { audio?: boolean }) => (
  <div className={audio ? "space-y-2.5" : "space-y-3"}>
    {items.map((item) => (
      <AttachmentFileRow key={item.attachment.name} item={item} creator={creators?.get(item.attachment.creator)} audio={audio} />
    ))}
  </div>
);

export const AttachmentUnusedRows = ({ items, creators }: FileRowsProps) => {
  return (
    <div className="space-y-2.5">
      {items.map((item) => (
        <article
          key={item.attachment.name}
          className="flex items-center gap-2.5 rounded-[18px] border border-mu-warning/30 bg-mu-warning-soft p-3"
        >
          <AttachmentThumb item={item} className="h-10 w-10 shrink-0" />

          <div className="min-w-0 flex-1">
            <AttachmentFilename filename={item.attachment.filename} />
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
              <AttachmentMetadataLine className="min-w-0 max-w-full" items={[item.fileTypeLabel, item.fileSizeLabel, item.createdLabel]} />
              <AttachmentCreator creatorName={item.attachment.creator} user={creators?.get(item.attachment.creator)} />
              <AttachmentSourceChip unlinkedLabelKey="attachment-library.labels.not-linked" />
            </div>
          </div>

          <AttachmentOpenButton className="text-mu-warning/90 hover:text-mu-warning" href={item.sourceUrl} />
        </article>
      ))}
    </div>
  );
};
