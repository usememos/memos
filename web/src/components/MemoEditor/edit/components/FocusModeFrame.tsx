import { Dialog } from "@base-ui/react/dialog";
import { Button, Tooltip } from "@usememos/ui";
import { Minimize2Icon, XIcon } from "lucide-react";
import { type ReactNode, type Ref, useRef } from "react";
import SpaceIcon from "@/components/SpaceIcon";
import { useSpaceContext } from "@/contexts/SpaceContext";
import { extractSpaceUidFromName } from "@/lib/space-display";
import { useTranslate } from "@/utils/i18n";
import { stopHandledEscape } from "../../dialog";
import type { FocusModeExitButtonProps } from "../types";

export function FixedSpace({ name }: { name: string }) {
  const { spaceByName, duplicateSpaceTitles } = useSpaceContext();
  const space = spaceByName.get(name);
  const uid = extractSpaceUidFromName(name);
  const title = space?.title ? (duplicateSpaceTitles.has(space.title) ? `${space.title} (${uid})` : space.title) : uid;
  return (
    <>
      <span className="flex min-w-0 items-center gap-1 mu-caption text-mu-text-secondary" title={title}>
        <SpaceIcon icon={space?.icon} variant="badge" />
        <span className="truncate">{title}</span>
      </span>
      <span aria-hidden className="mu-caption text-mu-text-secondary">
        ·
      </span>
    </>
  );
}

interface FrameProps {
  ref: Ref<HTMLDivElement>;
  children: ReactNode;
  footer: ReactNode;
  className: string;
  expanded: boolean;
  hosted: boolean;
  onCollapse: () => void;
}

// Keep the same editor DOM and undo stack while Base UI takes over focus,
// background interaction and Escape. The global composer already has a dialog.
export function FocusModeFrame({ ref, children, footer, className, expanded, hosted, onCollapse }: FrameProps) {
  const t = useTranslate();
  const anchor = useRef<HTMLDivElement>(null);
  if (hosted)
    return (
      <div ref={ref} className={className}>
        {children}
        {footer}
      </div>
    );
  // Base UI treats dialogs under even a closed Root as nested and omits their
  // backdrops. Keep the inline toolbar and attachment dialogs outside that Root.
  return (
    <div ref={expanded ? undefined : ref} className={expanded ? "contents" : className}>
      <div ref={anchor} className="contents" />
      <Dialog.Root
        open={expanded}
        onOpenChange={(open) => {
          if (!open && expanded) onCollapse();
        }}
      >
        <Dialog.Portal container={anchor} keepMounted className="contents">
          {expanded && (
            <Dialog.Backdrop forceRender className="fixed inset-0 z-(--mu-layer-overlay) bg-mu-overlay backdrop-blur-sm print:hidden" />
          )}
          <Dialog.Popup
            ref={expanded ? ref : undefined}
            data-slot={expanded ? undefined : "inline-editor-body"}
            className={expanded ? className : "contents"}
            onKeyDown={stopHandledEscape}
            hidden={false}
            role={expanded ? "dialog" : "group"}
            aria-label={expanded ? t("editor.focus-mode") : undefined}
            aria-modal={expanded || undefined}
            initialFocus={false}
            finalFocus={false}
          >
            {children}
            {expanded && footer}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
      {!expanded && footer}
    </div>
  );
}

/** Leaves the frame the editor sits in: minimizes inline focus mode, or closes a host-owned frame. */
export function FocusModeExitButton({ action, onExit }: FocusModeExitButtonProps) {
  const t = useTranslate();
  const label = t(action === "close" ? "common.close" : "editor.exit-focus-mode");
  const Icon = action === "close" ? XIcon : Minimize2Icon;

  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={<Button variant="ghost" aria-label={label} onClick={onExit} icon={<Icon />} />} />
      <Tooltip.Popup>{label}</Tooltip.Popup>
    </Tooltip.Root>
  );
}
