import type React from "react";
import { useEffect, useState } from "react";
import { useLinkMetadata } from "@/hooks/useMemoQueries";
import { cn } from "@/lib/utils";
import { LinkExcerpt } from "./LinkExcerpt";

interface LinkMetadataCardProps {
  anchorRef?: React.Ref<HTMLAnchorElement>;
  ownerMemo?: string;
  url: string;
  fallback: React.ReactNode;
  enabled?: boolean;
}

function getHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

const LinkMetadataCard = ({ anchorRef, ownerMemo, url, fallback, enabled = true }: LinkMetadataCardProps) => {
  const [imageFailed, setImageFailed] = useState(false);
  const { data: metadata, isSuccess } = useLinkMetadata(url, { enabled });

  const title = metadata?.title.trim() ?? "";
  const description = metadata?.description.trim() ?? "";
  const image = metadata?.image.trim() ?? "";
  const hostname = getHostname(metadata?.url || url);
  const hasUsefulMetadata = title !== "" || description !== "";

  useEffect(() => {
    setImageFailed(false);
  }, [url, image]);

  if (!isSuccess || !hasUsefulMetadata) {
    return fallback;
  }

  return (
    <>
      <a
        ref={anchorRef}
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className={cn(
          "group flex w-full max-w-full overflow-hidden rounded-mu-md border border-mu-line text-mu-text no-underline transition-colors",
          "hover:bg-mu-hover/20 mu-focus focus-visible:border-mu-focus",
        )}
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 px-3 py-2.5">
          {hostname && <span className="truncate mu-caption text-mu-text-secondary">{hostname}</span>}
          {title && <span className="line-clamp-2 mu-label font-semibold text-mu-text">{title}</span>}
          {description && <span className="line-clamp-1 mu-caption text-mu-text-secondary sm:line-clamp-2">{description}</span>}
        </span>
        {image && !imageFailed && (
          <span className="flex w-1/4 max-w-28 shrink-0 items-center border-s border-mu-line/70 bg-mu-well/40">
            <span className="aspect-[1.91/1] w-full overflow-hidden">
              <img
                src={image}
                alt=""
                className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.01]"
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => setImageFailed(true)}
              />
            </span>
          </span>
        )}
      </a>
      {enabled && ownerMemo && title && !description && metadata?.url === url && /^https:\/\/[a-z0-9.-]+\/[a-z0-9_./~-]*$/i.test(url) && (
        <LinkExcerpt key={ownerMemo + ":" + url} memo={ownerMemo} url={url} />
      )}
    </>
  );
};

export default LinkMetadataCard;
