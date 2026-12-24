import { cn } from "@/lib/utils";
import { METADATA_ROW_CONTENT_TEXT_CLASSES } from "../MetadataSection";

/** Keep a short extension visible when the file type column is hidden. */
const AttachmentFilename = ({ filename }: { filename: string }) => {
  const extension = /\.[a-z0-9]{1,8}$/i.exec(filename);
  if (!extension?.index) return <span className={METADATA_ROW_CONTENT_TEXT_CLASSES}>{filename}</span>;

  return (
    <span className={cn(METADATA_ROW_CONTENT_TEXT_CLASSES, "max-sm:flex")}>
      <span className="truncate">{filename.slice(0, extension.index)}</span>
      <span className="shrink-0">{extension[0]}</span>
    </span>
  );
};

export default AttachmentFilename;
