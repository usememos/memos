import { Toggle, Tooltip } from "@usememos/ui";
import { type CSSProperties, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { emojiName } from "@/lib/emoji";
import { cn } from "@/lib/utils";
import type { ReactionActions } from "./hooks";
import "./reaction.css";

// Match common reactions by their base glyph, including skin tones and presentation variants.
function reactionHue(emoji: string) {
  if (/^[❤💕💖💗💓💞💘💝🩷😍🥰😘🌸]/u.test(emoji)) return 355;
  if (/^[🔥🧡💥💯😡🤬]/u.test(emoji)) return 40;
  if (/^[👍👎👏🤝💪💛⭐🌟✨😀-🙏]/u.test(emoji)) return 75;
  if (/^[✅💚🌱🌿🍀]/u.test(emoji)) return 150;
  if (/^[🎉🥳🚀💜🦄]/u.test(emoji)) return 295;
  return 255;
}

function useReactionMotion(count: number, adding: boolean) {
  const keyboardClick = useRef<boolean | undefined>(undefined);
  const previous = useRef(count);
  const [change, setChange] = useState<{ from?: number; added: boolean } | null>(null);
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = count;
    // A saved reaction replaces the optimistic one without changing the count. Let the burst finish.
    if (from === count && !adding) return;
    // The picker returns focus to its trigger. A direct click has its own input information.
    const keyboard = keyboardClick.current ?? document.activeElement?.matches(":focus-visible");
    keyboardClick.current = undefined;
    if (keyboard || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setChange(null);
      return;
    }
    setChange({ from: from === count ? undefined : from, added: adding });
  }, [count, adding]);

  return { change, keyboardClick, finish: () => setChange(null) };
}

interface Props {
  actions: ReactionActions;
  reactionType: string;
  names: string[];
}

const ReactionView = ({ actions, reactionType, names }: Props) => {
  const count = names.length;
  const participants = names.join(", ");
  const pressed = actions.hasReacted(reactionType);
  const clickable = actions.canReact || (actions.canWithdraw && pressed);
  const tone = pressed ? ({ "--reaction-hue": reactionHue(reactionType) } as CSSProperties) : undefined;
  const { change, keyboardClick, finish } = useReactionMotion(count, actions.pendingAddition === reactionType);
  const [open, setOpen] = useState(false);
  const triggerId = useId();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const longPressed = useRef(false);
  const clearTimer = () => clearTimeout(timer.current);
  useEffect(() => clearTimer, []);

  const label = (
    <span
      className="inline-flex items-center gap-1"
      aria-hidden
      onAnimationEnd={(event) => {
        if (event.animationName === (change?.added ? "reaction-sparks" : "reaction-roll")) {
          finish();
        }
      }}
    >
      <span className={cn("mu-body relative", change?.added && "reaction-pop")}>
        <span className="block">{reactionType}</span>
      </span>
      <span className="mu-caption overflow-hidden tabular-nums">
        <span
          key={count}
          className="reaction-count relative block"
          data-previous={change?.from}
          data-decreased={(change?.from && change.from > count) || undefined}
        >
          {count}
        </span>
      </span>
    </span>
  );
  const accessibleName = `${emojiName(reactionType)}: ${count} · ${participants}`;

  return (
    <Tooltip.Root open={open} onOpenChange={setOpen} triggerId={triggerId}>
      <Tooltip.Trigger
        id={triggerId}
        onPointerDown={(event) => {
          if (event.pointerType !== "touch") return;
          longPressed.current = false;
          clearTimer();
          timer.current = setTimeout(() => {
            longPressed.current = true;
            setOpen(true);
          }, 500);
        }}
        onPointerUp={() => {
          clearTimer();
          if (longPressed.current) timer.current = setTimeout(() => setOpen(false), 2000);
        }}
        onPointerCancel={() => {
          clearTimer();
          longPressed.current = false;
          setOpen(false);
        }}
        onPointerLeave={() => {
          clearTimer();
          if (longPressed.current) setOpen(false);
        }}
        onContextMenu={(event) => {
          if (longPressed.current) event.preventDefault();
        }}
        onClickCapture={(event) => {
          if (longPressed.current) {
            event.preventDefault();
            event.stopPropagation();
            longPressed.current = false;
          }
        }}
        render={
          clickable ? (
            <Toggle
              variant="soft"
              shape="pill"
              size="sm"
              className={cn("shrink-0", pressed && "reaction-selected")}
              style={tone}
              aria-label={accessibleName}
              aria-disabled={actions.isPending}
              pressed={pressed}
              onPressedChange={(_, { event }) => {
                if (actions.handleReactionClick(reactionType)) keyboardClick.current = event instanceof MouseEvent && event.detail === 0;
              }}
            />
          ) : (
            <span
              role="img"
              aria-label={accessibleName}
              style={tone}
              className={cn(
                "inline-flex h-6 shrink-0 items-center rounded-mu-full px-2",
                pressed ? "border reaction-selected" : "bg-mu-hover text-mu-text-secondary",
              )}
            />
          )
        }
      >
        {label}
      </Tooltip.Trigger>
      <Tooltip.Popup className="max-w-64">
        <p>{participants}</p>
      </Tooltip.Popup>
    </Tooltip.Root>
  );
};

export default ReactionView;
