import { Button, Dialog } from "@usememos/ui";
import {
  AstroidIcon,
  CalendarDaysIcon,
  CodeXmlIcon,
  HashIcon,
  LibraryIcon,
  ListChecksIcon,
  LockIcon,
  type LucideIcon,
  MapIcon,
  MessageSquareIcon,
  NotebookPenIcon,
  PaperclipIcon,
  PenLineIcon,
  TextIcon,
  UsersIcon,
} from "lucide-react";
import { type ComponentType, type KeyboardEvent, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useTranslate } from "@/utils/i18n";
import { IntroScene, KeepScene, type SceneProps, ShareScene, WRITE_DWELL_MS, WriteScene } from "./scenes";
import { usePlayback, useReducedMotion } from "./usePlayback";

interface Row {
  icon: LucideIcon;
  label: string;
  text: string;
}

interface Page {
  icon: LucideIcon;
  title: string;
  sub: string;
  Scene: ComponentType<SceneProps>;
  /** One row per step of the scene, in the order the scene plays them. */
  rows: Row[];
  dwell?: readonly number[];
}

interface Props {
  open: boolean;
  /** Every way out counts the same: Skip, the last button, Escape and a click outside. */
  onOpenChange: (open: boolean) => void;
  /**
   * Finds the composer the guide sits over. With it the last button reads "Start writing"
   * and puts the caret there; without it the button reads "Done".
   */
  composer?: () => HTMLElement | null;
}

const SETTLE = "duration-(--mu-duration-settle) ease-(--mu-ease-out) motion-reduce:transition-none";
const FOCUS = "border border-transparent mu-focus focus-visible:border-mu-focus";

/**
 * The welcome guide a new account sees once on Home: an intro, then Write, Keep and Share.
 * Each page is a scene of real components over a few rows. The scene plays once, one step
 * per row; the row for the current step is lit, and picking a row plays its step again.
 *
 * All pages are laid out in one grid cell so the tallest sets the height and the footer,
 * which belongs to the dialog rather than to any page, never moves between pages.
 */
const WelcomeGuideDialog = ({ open, onOpenChange, composer }: Props) => {
  const t = useTranslate();
  const [index, setIndex] = useState(0);
  // A page reached from the keyboard is there on the next frame; the pointer gets the short slide.
  const [instant, setInstant] = useState(false);
  const still = useReducedMotion();
  const nextRef = useRef<HTMLButtonElement>(null);
  const landing = useRef(false);

  const pages: Page[] = [
    {
      icon: NotebookPenIcon,
      title: t("welcome.title"),
      sub: t("welcome.headline"),
      Scene: IntroScene,
      rows: [
        { icon: PenLineIcon, label: t("welcome.write"), text: t("welcome.intro-write") },
        { icon: LibraryIcon, label: t("welcome.keep"), text: t("welcome.intro-keep") },
        { icon: UsersIcon, label: t("welcome.share"), text: t("welcome.intro-share") },
      ],
    },
    {
      icon: PenLineIcon,
      title: t("welcome.write"),
      sub: t("welcome.write-sub"),
      Scene: WriteScene,
      dwell: WRITE_DWELL_MS,
      rows: [
        { icon: TextIcon, label: t("welcome.no-title"), text: t("welcome.no-title-text") },
        { icon: CodeXmlIcon, label: t("welcome.markdown"), text: t("welcome.markdown-text") },
        { icon: PaperclipIcon, label: t("welcome.attach"), text: t("welcome.attach-text") },
      ],
    },
    {
      icon: LibraryIcon,
      title: t("welcome.keep"),
      sub: t("welcome.keep-sub"),
      Scene: KeepScene,
      rows: [
        { icon: CalendarDaysIcon, label: t("common.calendar"), text: t("welcome.calendar-text") },
        { icon: HashIcon, label: t("common.tags"), text: t("welcome.tags-text") },
        { icon: ListChecksIcon, label: t("common.views"), text: t("welcome.views-text") },
        { icon: MapIcon, label: t("common.map"), text: t("welcome.map-text") },
      ],
    },
    {
      icon: UsersIcon,
      title: t("welcome.share"),
      sub: t("welcome.share-sub"),
      Scene: ShareScene,
      rows: [
        { icon: LockIcon, label: t("common.visibility"), text: t("welcome.visibility-text") },
        { icon: AstroidIcon, label: t("space.spaces"), text: t("welcome.spaces-text") },
        { icon: MessageSquareIcon, label: t("welcome.comments"), text: t("welcome.comments-text") },
      ],
    },
  ];
  const page = pages[index];
  const last = index === pages.length - 1;
  const playback = usePlayback({ page: index, steps: page.rows.length, dwell: page.dwell, playing: open, still });

  const go = (next: number, byKeyboard = false) => {
    setInstant(byKeyboard);
    setIndex(Math.max(0, Math.min(pages.length - 1, next)));
  };
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) setIndex(0);
    onOpenChange(nextOpen);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowRight") go(index + 1, true);
    if (event.key === "ArrowLeft") go(index - 1, true);
  };
  const finish = () => {
    landing.current = Boolean(composer);
    handleOpenChange(false);
  };
  const resolveFinalFocus = () => {
    const land = landing.current;
    landing.current = false;
    return (land && composer?.()) || true;
  };
  const pageOf = t("welcome.page-of", { current: index + 1, total: pages.length });

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Popup variant="bare" sheet={false} initialFocus={nextRef} finalFocus={resolveFinalFocus} onKeyDown={handleKeyDown}>
        {/* The guide's paper is the page background, not the popup surface. */}
        <div className="flex flex-col bg-mu-canvas">
          <div className="relative grid">
            {/* One stage for every scene: it stays put while the pages change, and is taller under the intro. */}
            <div
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute inset-x-1 top-1 h-68 bg-mu-well/60 transition-[clip-path]",
                SETTLE,
                instant && "transition-none",
                index === 0
                  ? "[clip-path:inset(0_0_0_0_round_var(--mu-radius-xl))]"
                  : "[clip-path:inset(0_0_4rem_0_round_var(--mu-radius-xl))]",
              )}
            />
            {pages.map(({ Scene, ...item }, pageIndex) => {
              const active = pageIndex === index;
              const scene = active ? playback : { step: still ? item.rows.length : 0, lit: null, run: 0 };
              return (
                <section
                  key={item.title}
                  className={cn(
                    "relative col-start-1 row-start-1 flex min-w-0 flex-col transition-[opacity,translate,visibility]",
                    SETTLE,
                    instant && "transition-none",
                    !active && "invisible opacity-0",
                    pageIndex < index && "-translate-x-2 rtl:translate-x-2",
                    pageIndex > index && "translate-x-2 rtl:-translate-x-2",
                  )}
                  aria-hidden={!active}
                  inert={!active}
                >
                  <Scene step={scene.step} lit={scene.lit} run={scene.run} />
                  <div className="flex flex-col px-7 pt-5 pb-1">
                    <div className="flex items-center gap-2.5">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-mu-lg bg-mu-primary/10 text-mu-primary">
                        <item.icon className="mu-icon" />
                      </span>
                      {active ? <Dialog.Title>{item.title}</Dialog.Title> : <span className="mu-title">{item.title}</span>}
                    </div>
                    {active ? (
                      <Dialog.Description className="mt-1.5">{item.sub}</Dialog.Description>
                    ) : (
                      <p className="mt-1.5 mu-body text-mu-text-secondary">{item.sub}</p>
                    )}
                    <ul className="-mx-2 mt-3 grid grid-cols-[fit-content(44%)_minmax(0,1fr)] gap-x-4 gap-y-0.5">
                      {item.rows.map((row, rowIndex) => {
                        const lit = scene.lit === rowIndex + 1;
                        return (
                          <li key={row.label} className="contents">
                            <button
                              type="button"
                              className={cn(
                                "col-span-full grid grid-cols-subgrid items-start rounded-mu-lg px-[7px] py-[9px] text-start mu-body hover:bg-mu-hover",
                                FOCUS,
                                // A step ago this row was only hovered; lit is the stronger fill so the two never look alike.
                                lit && "bg-mu-selected hover:bg-mu-selected",
                              )}
                              onClick={() => playback.show(rowIndex + 1)}
                            >
                              <span className="flex min-w-0 items-start gap-1.5 mu-label wrap-anywhere text-mu-text">
                                <row.icon className={cn("mt-0.5 mu-icon shrink-0", !lit && "text-mu-text-secondary")} />
                                {row.label}
                              </span>
                              <span className={cn("min-w-0", lit ? "text-mu-text" : "text-mu-text-secondary")}>{row.text}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </section>
              );
            })}
          </div>
          <div className="flex items-center gap-3 px-7 pt-3 pb-5">
            <Button
              variant="ghost"
              className={cn("-ms-2.5", last && "invisible")}
              tabIndex={last ? -1 : undefined}
              onClick={() => handleOpenChange(false)}
            >
              {t("welcome.skip")}
            </Button>
            <div className="flex flex-1 items-center justify-center" role="group" aria-label={pageOf}>
              {pages.map((item, pageIndex) => (
                <button
                  key={item.title}
                  type="button"
                  aria-label={item.title}
                  aria-current={pageIndex === index ? "step" : undefined}
                  className={cn("group flex size-6 items-center justify-center rounded-mu-sm", FOCUS)}
                  onClick={() => go(pageIndex)}
                >
                  <span
                    className={cn(
                      "h-[3px] w-[18px] rounded-full",
                      pageIndex === index ? "bg-mu-text" : "bg-mu-text-secondary/35 group-hover:bg-mu-text-secondary",
                    )}
                  />
                </button>
              ))}
            </div>
            <Button variant="primary" ref={nextRef} onClick={() => (last ? finish() : go(index + 1))}>
              {last ? t(composer ? "welcome.start" : "welcome.done") : t("welcome.next")}
            </Button>
          </div>
          {/* The dialog's name changes with the page, but focus stays on Next, so say the change. */}
          <p className="mu-visually-hidden" aria-live="polite">
            {pageOf}. {page.title}
          </p>
        </div>
      </Dialog.Popup>
    </Dialog.Root>
  );
};

export default WelcomeGuideDialog;
