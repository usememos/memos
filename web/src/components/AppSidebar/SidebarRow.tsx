import { HashIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { SCOPE_PANEL_ICON_CLASSES, SIDEBAR_LEADING_SLOT_CLASSES, sidebarSurfaceVariants } from "./sidebar-layout";

/**
 * The rail's row rhythm — height, type scale, radius, padding, gap. Every list in the
 * sidebar is built from this, so a row reads the same whether it is a view, a setting or
 * a tag. Split from the focus treatment because a row is not always its own focus target:
 * non-interactive headers (`MonthNavigator`) take the box alone, single-control rows take
 * `SIDEBAR_ROW_CLASSES`, and split rows carrying a secondary control take
 * `SIDEBAR_SPLIT_ROW_CLASSES`.
 */
export const SIDEBAR_ROW_BOX_CLASSES = `${sidebarSurfaceVariants({ role: "row" })} group transition-colors`;

export const SIDEBAR_ROW_CLASSES = `${SIDEBAR_ROW_BOX_CLASSES} border border-transparent mu-focus focus-visible:border-mu-focus`;

/**
 * Wrapper box for a split row (a primary label button paired with a secondary slot control
 * such as a view's ⋯ menu or a tag branch's disclosure chevron). Reserves the same 1px focus
 * border as `SIDEBAR_ROW_CLASSES` and highlights the full row box when its primary label
 * control (`data-sidebar-row-label`) receives keyboard focus, keeping secondary controls as
 * independent focus stops.
 */
export const SIDEBAR_SPLIT_ROW_CLASSES = `${SIDEBAR_ROW_BOX_CLASSES} border border-transparent has-[[data-sidebar-row-label]:focus-visible]:border-mu-focus`;

export const SIDEBAR_ROW_ICON_CLASSES =
  // The md row's 16px icon at the md stroke. It sits a step behind the label at rest, so the
  // label leads; it takes the row's ink on the current page and the accent when checked.
  "mu-icon me-auto shrink-0 text-mu-text-secondary/70 group-data-current:text-current group-data-checked:text-mu-primary";
const SIDEBAR_ROW_COUNT_CLASSES = "mu-caption tabular-nums text-mu-text-secondary group-data-checked:text-mu-primary";

/**
 * The focusable body of a split row — rows whose box is a wrapper (`SIDEBAR_SPLIT_ROW_CLASSES`)
 * carrying other controls put their label layout here and mark the button with
 * `data-sidebar-row-label=""` so keyboard focus frames the full row box. The gap must stay
 * equal to the box's own `gap-1` or slot alignment breaks between one-control and split rows.
 */
export const SIDEBAR_ROW_LABEL_CLASSES = "flex h-full min-w-0 flex-1 items-center gap-1 text-start outline-none";

/**
 * Fixed leading slot: a 20px column begins on the artwork rail. Small glyphs pin to its
 * start while 20px marks fill it; the following 4px gap puts every first-level label on
 * the same rail without compensating margins.
 */
export const SIDEBAR_ROW_SLOT_CLASSES = SIDEBAR_LEADING_SLOT_CLASSES;

/** A slot that is itself a control (disclosure, row menu): same box plus the hover chip. */
export const SIDEBAR_ROW_SLOT_BUTTON_CLASSES = `${SIDEBAR_ROW_SLOT_CLASSES} relative rounded hover:bg-mu-hover after:absolute after:-inset-0.5 after:content-[''] border border-transparent mu-focus focus-visible:border-mu-focus`;

/**
 * Trailing rail for counts, wide enough that digits align down the list. Counts stay
 * end-aligned; the 1px end margin is optical, centring a single digit on the action axis.
 */
export const SIDEBAR_ROW_COUNT_RAIL_CLASSES = `${SIDEBAR_ROW_COUNT_CLASSES} me-px min-w-[3ch] shrink-0 text-end`;

/** The standard icon-in-slot pairing, so every list renders its glyphs identically. */
export const SidebarRowIconSlot = ({ icon: Icon }: { icon: LucideIcon }) => (
  <span className={SIDEBAR_ROW_SLOT_CLASSES} aria-hidden="true">
    <Icon className={SIDEBAR_ROW_ICON_CLASSES} />
  </span>
);

/**
 * A tag row's # mark, one icon step below the row's: the same glyph repeats down the whole
 * list, so it is texture beside the label rather than a sign to read.
 */
export const SidebarTagMark = ({ className }: { className?: string }) => (
  <HashIcon aria-hidden="true" className={cn(SIDEBAR_ROW_ICON_CLASSES, "mu-icon-sm", className)} />
);

/** The tag mark in the standard leading slot. */
export const SidebarTagMarkSlot = () => (
  <span className={SIDEBAR_ROW_SLOT_CLASSES} aria-hidden="true">
    <SidebarTagMark />
  </span>
);

/**
 * The scope panel's leading icon (see sidebar-layout): links, actions and submenu triggers in
 * the panel share the 20px leading slot with the sidebar rows above them.
 */
export const ScopePanelRowIcon = ({ icon: Icon, className }: { icon: LucideIcon; className?: string }) => (
  <span className={SIDEBAR_LEADING_SLOT_CLASSES} aria-hidden="true">
    <Icon className={cn(SCOPE_PANEL_ICON_CLASSES, className)} />
  </span>
);

/**
 * One selected look per meaning, kept together so lists cannot drift apart.
 * `current` is the place you are (nav pills, settings sections, list scopes) and fills the
 * row. `checked` is a filter that is on (a view, a tag) and must never read as a page: no
 * surface, foreground text, an accent mark on the rail edge, accent icon and count.
 */
export type SidebarRowState = "idle" | "current" | "checked";

const SIDEBAR_ROW_HOVER_CLASSES = "hover:bg-mu-hover/65 hover:text-mu-text";

export const sidebarRowStateClasses = (state: SidebarRowState = "idle") => {
  // Selection never changes weight (the type rules), so labels do not shift: fill and color carry it.
  if (state === "current") return "bg-mu-hover text-mu-text";
  if (state === "checked") {
    // The mark hangs in the rail's 12px inset so the label stays on its rail.
    return `relative text-mu-text ${SIDEBAR_ROW_HOVER_CLASSES} before:absolute before:inset-y-1.5 before:-start-3 before:w-0.5 before:rounded-e-full before:bg-mu-primary before:content-['']`;
  }
  return `text-mu-text-secondary ${SIDEBAR_ROW_HOVER_CLASSES}`;
};

/** Goes on the row box so the icon slot and count rail inside it can take the row's state colour. */
export const sidebarRowStateAttributes = (state: SidebarRowState) => ({
  "data-current": state === "current" ? "" : undefined,
  "data-checked": state === "checked" ? "" : undefined,
});

interface Props {
  state?: SidebarRowState;
  icon?: LucideIcon;
  label: ReactNode;
  count?: number;
  onClick?: () => void;
  trailing?: ReactNode;
}

const SidebarRow = ({ state = "idle", icon: Icon, label, count, onClick, trailing }: Props) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={state !== "idle" || undefined}
    {...sidebarRowStateAttributes(state)}
    className={cn(SIDEBAR_ROW_CLASSES, sidebarRowStateClasses(state))}
  >
    {Icon && <SidebarRowIconSlot icon={Icon} />}
    <span data-sidebar-label className="min-w-0 flex-1 truncate text-start">
      {label}
    </span>
    {count != null && count > 0 && <span className={SIDEBAR_ROW_COUNT_RAIL_CLASSES}>{count}</span>}
    {trailing}
  </button>
);

export default SidebarRow;
