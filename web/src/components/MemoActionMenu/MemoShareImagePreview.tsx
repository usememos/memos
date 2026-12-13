import { forwardRef, useMemo } from "react";
import { MemoContentView } from "@/components/MemoEditor/view/MemoContentView";
import UserAvatar from "@/components/UserAvatar";
import i18n from "@/i18n";
import { cn } from "@/lib/utils";
import { useTranslate } from "@/utils/i18n";
import { useMemoViewContext } from "../MemoView/MemoViewContext";
import { buildMemoShareImagePreviewModel } from "./memoShareImagePreviewModel";

const MemoShareImagePreview = forwardRef<HTMLDivElement, { width: number }>(({ width }, ref) => {
  const t = useTranslate();
  const { memo, creator, blurred, showBlurredContent } = useMemoViewContext();
  const fallbackDisplayName = t("common.memo");
  const locale = i18n.language;

  const preview = useMemo(
    () =>
      buildMemoShareImagePreviewModel({
        memo,
        creator,
        fallbackDisplayName,
        locale,
      }),
    [creator, fallbackDisplayName, locale, memo],
  );

  // Safari does not paint content-visibility: auto blocks in the exported image, so paint every block here.
  return (
    <div
      ref={ref}
      className="overflow-hidden rounded-mu-xl border border-mu-line/50 bg-mu-canvas p-2 sm:p-2.5 [&_.mbe-root>.mbe-lazy]:[content-visibility:visible]!"
      style={{ width }}
    >
      <div className="overflow-hidden rounded-mu-lg border border-mu-line/60 bg-mu-canvas p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <UserAvatar avatarUrl={preview.avatarUrl} name={preview.displayName} className="h-8 w-8" />
            <div className="min-w-0">
              <div className="truncate mu-label-sm text-mu-text">{preview.displayName}</div>
              {preview.formattedDisplayTime && (
                <div className="truncate mu-caption text-mu-text-secondary">{preview.formattedDisplayTime}</div>
              )}
            </div>
          </div>
        </div>

        <div className="mt-4">
          <div className={cn("pointer-events-none", blurred && !showBlurredContent && "blur-lg")}>
            <MemoContentView
              content={memo.content}
              attachments={memo.attachments}
              compact={false}
              contentClassName="mu-body leading-6.5 sm:text-[15px]"
            />
          </div>
        </div>

        {preview.visualItems.length > 0 && (
          <div className={cn("mt-4 grid gap-1.5", preview.visualItems.length === 1 ? "grid-cols-1" : "grid-cols-2")}>
            {preview.visualItems.slice(0, 4).map((item, index) => (
              <div
                key={item.id}
                className={cn(
                  "relative overflow-hidden rounded-mu-md border border-mu-line/70 bg-mu-well/30",
                  preview.visualItems.length === 1 ? "aspect-[4/3]" : "aspect-square",
                  preview.visualItems.length === 3 && index === 0 && "col-span-2 aspect-[2.2/1]",
                )}
              >
                <img src={item.posterUrl} alt={item.filename} className="h-full w-full object-cover" loading="eager" decoding="async" />
                {index === 3 && preview.visualItems.length > 4 && (
                  <div className="absolute inset-0 flex items-center justify-center bg-mu-text/35 mu-title text-mu-canvas">
                    +{preview.visualItems.length - 4}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {preview.footerBadges.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-1.5">
            {preview.footerBadges.map((badge) => (
              <span
                key={badge.type}
                className="inline-flex rounded-full border border-mu-line/70 bg-mu-well/55 px-2 py-0.5 mu-caption text-mu-text-secondary"
              >
                {badge.count} {t("common.attachments").toLowerCase()}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});

MemoShareImagePreview.displayName = "MemoShareImagePreview";

export default MemoShareImagePreview;
