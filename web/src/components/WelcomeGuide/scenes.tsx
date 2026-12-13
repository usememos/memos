import { Badge, Checkbox } from "@usememos/ui";
import dayjs from "dayjs";
import {
  AstroidIcon,
  CalendarDaysIcon,
  ChevronDownIcon,
  EllipsisIcon,
  ImageIcon,
  LibraryIcon,
  ListChecksIcon,
  LockIcon,
  MapIcon,
  MapPinIcon,
  PaperclipIcon,
  PlusIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { MonthCalendar } from "@/components/ActivityCalendar/MonthCalendar";
import {
  SIDEBAR_ROW_CLASSES,
  SidebarRowIconSlot,
  SidebarTagMarkSlot,
  sidebarRowStateAttributes,
  sidebarRowStateClasses,
} from "@/components/AppSidebar/SidebarRow";
import SidebarSection from "@/components/AppSidebar/SidebarSection";
import { sidebarSurfaceVariants } from "@/components/AppSidebar/sidebar-layout";
import { MEMO_CARD_BASE_CLASSES } from "@/components/MemoView/constants";
import UserAvatar from "@/components/UserAvatar";
import VisibilityIcon from "@/components/VisibilityIcon";
import { getPersianMonthBounds, getPersianMonthKey, ISO_DATE_FORMAT, usesPersianCalendar } from "@/lib/calendar-utils";
import { cn } from "@/lib/utils";
import { Visibility } from "@/types/proto/api/memo_service_pb";
import { useTranslate } from "@/utils/i18n";

/**
 * The guide's scenes: real components with sample content, played one step at a time.
 * Each step belongs to one row under the scene, so the row says what the scene just did.
 * Nothing in a scene can be operated or read aloud: the page's text carries the meaning.
 */

export interface SceneProps {
  /** How far the scene has played: everything up to this step is on. */
  step: number;
  /** The step being shown now, lit like its row. None while the scene is at rest. */
  lit: number | null;
  /** Changes each time a step is picked by hand: the lit step plays again, even when it was lit already. */
  run: number;
}

/** Every scene has this height so the stacked pages never shift; the intro alone is taller, as its stage is. */
const SCENE_CLASSES = "pointer-events-none relative mx-7 mt-1 h-52 shrink-0 overflow-hidden pt-4 select-none";

const TIMING = "duration-200 ease-(--mu-ease-out) motion-reduce:transition-none";
const FADE = `transition-opacity ${TIMING}`;
const RISE = `transition-[opacity,translate] ${TIMING}`;
/** A part that arrives with its step: it fades in over a 4px rise, and keeps its place while away. */
const arrives = (shown: boolean) => cn(RISE, !shown && "translate-y-1 opacity-0");

const Scene = ({ className, children }: { className?: string; children: ReactNode }) => (
  <div aria-hidden="true" inert className={cn(SCENE_CLASSES, className)}>
    {children}
  </div>
);

/** Two states of one mark in the same box, so the change never moves its neighbours. */
const Swap = ({ on, from, to }: { on: boolean; from: ReactNode; to: ReactNode }) => (
  <span className="inline-grid items-center">
    <span className={cn(FADE, "col-start-1 row-start-1", on && "opacity-0")}>{from}</span>
    <span className={cn(FADE, "col-start-1 row-start-1", !on && "opacity-0")}>{to}</span>
  </span>
);

/** A tag as the editor renders it inside memo content. */
const Tag = ({ children }: { children: ReactNode }) => (
  <span className="inline-flex items-center rounded-full border border-mu-primary bg-mu-primary/15 px-1.5 py-0.5 align-baseline text-[0.9em] leading-none text-mu-primary">
    #{children}
  </span>
);

const Task = ({ checked, className, children }: { checked?: boolean; className?: string; children: ReactNode }) => (
  <div className={cn("flex items-center gap-2 mu-body", className)}>
    <Checkbox checked={Boolean(checked)} readOnly />
    <span className={cn(checked && "text-mu-text-secondary line-through")}>{children}</span>
  </div>
);

const Card = ({ className, children }: { className?: string; children: ReactNode }) => (
  <div className={cn(MEMO_CARD_BASE_CLASSES, "mb-0", className)}>{children}</div>
);

const Meta = ({ time, lit, children }: { time: string; lit?: boolean; children?: ReactNode }) => (
  <div className="flex h-6 w-full items-center gap-2 mu-caption text-mu-text-secondary">
    <span className={cn(lit && "text-mu-text")}>{time}</span>
    {children}
  </div>
);

/** Intro: today's memo is written, yesterday's sits under it, and one of them is public. */
export const IntroScene = ({ step, lit }: SceneProps) => {
  const t = useTranslate();
  return (
    <Scene className="flex h-68 flex-col justify-center gap-2.5 pt-0">
      <Card className={arrives(step >= 1)}>
        <Meta time={t("welcome.sample.today")} lit={lit === 2}>
          <span className="ms-auto flex items-center gap-1">
            <VisibilityIcon visibility={Visibility.PRIVATE} className={cn(lit === 3 && "text-mu-text")} />
            <EllipsisIcon className="mu-icon text-mu-text-secondary" />
          </span>
        </Meta>
        <p className="mu-body">
          {t("welcome.sample.memo-release")} <Tag>{t("welcome.sample.tag-project")}</Tag>
        </p>
        <Task checked>{t("welcome.sample.task-sketch")}</Task>
        <Task>{t("welcome.sample.task-polish")}</Task>
      </Card>
      <Card className={arrives(step >= 2)}>
        <Meta time={t("welcome.sample.yesterday")} lit={lit === 2}>
          <span className="ms-auto flex items-center gap-1">
            <Swap
              on={step >= 3}
              from={<VisibilityIcon visibility={Visibility.PRIVATE} />}
              to={<VisibilityIcon visibility={Visibility.PUBLIC} className={cn(lit === 3 && "text-mu-text")} />}
            />
            <EllipsisIcon className="mu-icon text-mu-text-secondary" />
          </span>
        </Meta>
        <p className="mu-body">
          {t("welcome.sample.memo-preview")} <Tag>{t("welcome.sample.tag-design")}</Tag>
        </p>
      </Card>
    </Scene>
  );
};

type Typing = "waiting" | "typing" | "typed";

/** Splits text into the units a caret moves over, so a script with combining marks is never shown half-drawn. */
const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : undefined;
const units = (text: string) => (segmenter ? Array.from(segmenter.segment(text), (part) => part.segment) : Array.from(text));

/**
 * Counts from zero to `length` while `state` is "typing", spread over about `duration`
 * whatever the language's length, so a step always ends inside its dwell time.
 */
const useTicks = (length: number, state: Typing, duration: number, run: number) => {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (state !== "typing") return;
    let ticks = 0;
    setCount(0);
    const timer = window.setInterval(
      () => {
        ticks += 1;
        setCount(ticks);
        if (ticks >= length) window.clearInterval(timer);
      },
      Math.max(12, Math.min(40, duration / length)),
    );
    return () => {
      window.clearInterval(timer);
      // The next run starts from an empty line, not from this run's last frame.
      setCount(0);
    };
    // `run` is here to start the line over when its step is picked again.
  }, [length, state, duration, run]);
  if (state === "waiting") return 0;
  return state === "typed" ? length : Math.min(count, length);
};

/** Shares a tick count out over consecutive segments: how much of each is shown so far. */
const share = (ticks: number, lengths: number[]) => {
  let left = ticks;
  return lengths.map((length) => {
    const shown = Math.max(0, Math.min(length, left));
    left -= length;
    return shown;
  });
};

const MARK = "**";
/** Ticks the Markdown marks stay before they turn into bold, and the tag stays as text before it becomes a pill. */
const HOLD = 8;

/** How long the Write page's steps take: a line, then a formatted line and a tag, then the attachments. */
export const WRITE_DWELL_MS = [1700, 3200, 1700] as const;

/** Write: a line is typed with nothing to fill in first, Markdown forms as it is typed, and ＋ adds the rest. */
export const WriteScene = ({ step, lit, run }: SceneProps) => {
  const t = useTranslate();
  const phase = (own: number): Typing => (step < own ? "waiting" : step === own && lit === own ? "typing" : "typed");
  const lead = units(t("welcome.sample.write-lead"));
  const strong = units(t("welcome.sample.write-strong"));
  const tail = units(` ${t("welcome.sample.write-tail")} `);
  const tag = units(`#${t("welcome.sample.tag-reading")}`);

  const leadPhase = phase(1);
  const restPhase = phase(2);
  const leadShown = useTicks(lead.length, leadPhase, 900, run);
  const lengths = [1, MARK.length, strong.length, MARK.length, HOLD, tail.length, tag.length, HOLD];
  const restTicks = useTicks(
    lengths.reduce((sum, length) => sum + length, 0),
    restPhase,
    2300,
    run,
  );
  const [space, open, strongShown, close, formed, tailShown, tagShown, pilled] = share(restTicks, lengths);
  const isBold = formed === HOLD;
  const isPill = pilled === HOLD;
  const isTyping = (leadPhase === "typing" && leadShown < lead.length) || (restPhase === "typing" && !isPill);

  return (
    <Scene>
      <div className="flex flex-col gap-2 rounded-mu-lg border border-mu-line/70 bg-mu-surface px-3.5 py-3">
        <p className="min-h-10 mu-body max-sm:min-h-15">
          {leadShown === 0 && <span className="text-mu-text-secondary">{t("editor.any-thoughts")}</span>}
          {lead.slice(0, leadShown).join("")}
          {space > 0 && " "}
          {!isBold && <span className="text-mu-text-secondary">{MARK.slice(0, open)}</span>}
          {isBold ? <strong>{strong.join("")}</strong> : strong.slice(0, strongShown).join("")}
          {!isBold && <span className="text-mu-text-secondary">{MARK.slice(0, close)}</span>}
          {tail.slice(0, tailShown).join("")}
          {isPill ? <Tag>{t("welcome.sample.tag-reading")}</Tag> : tag.slice(0, tagShown).join("")}
          {isTyping && <span className="ms-px inline-block h-4 w-px bg-mu-text align-[-3px]" />}
        </p>
        <Task className={arrives(isPill)}>{t("welcome.sample.write-task")}</Task>
        <div className={cn("flex h-7 items-center gap-1.5 mu-caption text-mu-text-secondary", arrives(step >= 3))}>
          <span className="flex size-7 items-center justify-center rounded-mu-md bg-mu-well">
            <ImageIcon className="mu-icon-sm" />
          </span>
          <span className="flex h-7 items-center gap-1 rounded-mu-md border border-mu-line px-2">
            <PaperclipIcon className="mu-icon-sm" />
            {t("welcome.sample.file")}
          </span>
          <span className="flex h-7 min-w-0 items-center gap-1 rounded-mu-md border border-mu-line px-2">
            <MapPinIcon className="mu-icon-sm shrink-0" />
            <span className="truncate">{t("welcome.sample.place")}</span>
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={cn("flex size-7 items-center justify-center rounded-mu-md border border-mu-line/80", lit === 3 && "bg-mu-hover")}
          >
            <PlusIcon className="mu-icon" />
          </span>
          <span className="flex h-7 items-center gap-1 rounded-mu-md px-2 mu-caption text-mu-text-secondary">
            <LockIcon className="mu-icon-sm" />
            {t("memo.visibility.private")}
            <ChevronDownIcon className="mu-icon-xs" />
          </span>
          <span className="ms-auto flex h-7 items-center rounded-mu-md bg-mu-primary px-3 mu-label text-mu-on-primary">
            {t("editor.save")}
          </span>
        </div>
      </div>
    </Scene>
  );
};

const NO_ACTIVITY: Record<string, number> = {};

/**
 * The month the calendar shows and the days it marks. Early in a month there are too few
 * days behind today to mark, so the month before stands in.
 */
const specimenMonth = (persian: boolean) => {
  const now = new Date();
  if (persian) {
    const today = dayjs(now);
    const start = dayjs(getPersianMonthBounds(today.format(ISO_DATE_FORMAT)).start);
    const early = today.diff(start, "day") < 11;
    const shown = early ? start.subtract(1, "day") : today;
    const month = getPersianMonthKey(shown.format(ISO_DATE_FORMAT));
    const monthStart = dayjs(getPersianMonthBounds(shown.format(ISO_DATE_FORMAT)).start);
    const dates = early
      ? [2, 7, 8, 13, 16, 21, 22, 26].map((offset) => monthStart.add(offset, "day"))
      : [0, 1, 2, 4, 9, 10].map((offset) => today.subtract(offset, "day"));
    return { month, data: Object.fromEntries(dates.map((date, index) => [date.format(ISO_DATE_FORMAT), index % 3 === 0 ? 2 : 1])) };
  }
  const early = now.getDate() < 12;
  const shown = early ? new Date(now.getFullYear(), now.getMonth() - 1, 1) : now;
  const month = `${shown.getFullYear()}-${String(shown.getMonth() + 1).padStart(2, "0")}`;
  const days = early ? [3, 8, 9, 14, 17, 22, 23, 27] : [0, 1, 2, 4, 9, 10].map((back) => now.getDate() - back);
  const data = Object.fromEntries(days.map((day, index) => [`${month}-${String(day).padStart(2, "0")}`, index % 3 === 0 ? 2 : 1]));
  return { month, data };
};

/** Keep: the days fill in on the calendar, then a tag, a view and the map are picked in the sidebar. */
export const KeepScene = ({ step, lit }: SceneProps) => {
  const t = useTranslate();
  const { i18n } = useTranslation();
  const persian = usesPersianCalendar(i18n.language);
  const { month, data } = useMemo(() => specimenMonth(persian), [persian]);
  // A phone has room for one of the two: the calendar for its own step, the sidebar for the rest.
  // A scene shown finished with no row picked (reduced motion) is past the calendar's step.
  const sidebarOnPhone = (lit ?? step) >= 2;
  const pillClasses = cn(sidebarSurfaceVariants({ role: "navPill" }), sidebarRowStateClasses("current"), "gap-1.5 px-2 mu-label-sm");
  const tags: [string, number, boolean][] = [
    [t("welcome.sample.tag-ideas"), 1, false],
    [t("welcome.sample.tag-project"), 2, lit === 2],
  ];
  return (
    <Scene className="grid gap-4 pt-3 sm:grid-cols-[minmax(0,1fr)_150px]">
      <div className={cn(FADE, "col-start-1 row-start-1 mu-caption", sidebarOnPhone && "max-sm:opacity-0")}>
        <MonthCalendar month={month} data={step >= 1 ? data : NO_ACTIVITY} />
      </div>
      <div
        className={cn(
          FADE,
          "col-start-1 row-start-1 flex mu-compact flex-col gap-1.5 sm:col-start-2",
          !sidebarOnPhone && "max-sm:opacity-0",
        )}
      >
        <div className="flex items-center gap-1">
          <span className={pillClasses}>
            <LibraryIcon className="mu-icon" />
            {t("common.timeline")}
            <ChevronDownIcon className="mu-icon-xs" />
          </span>
          <span className="flex size-7 items-center justify-center text-mu-text-secondary">
            <CalendarDaysIcon className="mu-icon" />
          </span>
          <span
            className={cn(
              "flex size-7 items-center justify-center rounded-mu-md",
              lit === 4 ? "bg-mu-hover text-mu-text" : "text-mu-text-secondary",
            )}
          >
            <MapIcon className="mu-icon" />
          </span>
        </div>
        <SidebarSection label={t("common.views")}>
          <span
            className={cn(SIDEBAR_ROW_CLASSES, sidebarRowStateClasses(lit === 3 ? "current" : "idle"))}
            {...sidebarRowStateAttributes(lit === 3 ? "current" : "idle")}
          >
            <SidebarRowIconSlot icon={ListChecksIcon} />
            <span className="min-w-0 flex-1 truncate">{t("welcome.sample.view")}</span>
          </span>
        </SidebarSection>
        <SidebarSection label={t("common.tags")}>
          {tags.map(([tag, count, current]) => (
            <span
              key={tag}
              className={cn(SIDEBAR_ROW_CLASSES, sidebarRowStateClasses(current ? "current" : "idle"))}
              {...sidebarRowStateAttributes(current ? "current" : "idle")}
            >
              <SidebarTagMarkSlot />
              <span className="min-w-0 flex-1 truncate">{tag}</span>
              <span className="mu-caption text-mu-text-secondary/60 tabular-nums">{count}</span>
            </span>
          ))}
        </SidebarSection>
      </div>
    </Scene>
  );
};

/** Share: a private memo is made public, it sits in a space, and a member replies beneath it. */
export const ShareScene = ({ step, lit }: SceneProps) => {
  const t = useTranslate();
  return (
    <Scene>
      <Card>
        <Meta time={t("welcome.sample.today-early")}>
          <span className={arrives(step >= 2)}>
            <Badge tone="outline" icon={<AstroidIcon />}>
              {t("welcome.sample.space")}
            </Badge>
          </span>
          <span className="ms-auto flex items-center gap-1">
            <span className={cn("flex items-center gap-1", lit === 1 && "text-mu-text")}>
              <Swap
                on={step >= 1}
                from={<VisibilityIcon visibility={Visibility.PRIVATE} className="text-current" />}
                to={<VisibilityIcon visibility={Visibility.PUBLIC} className="text-current" />}
              />
              <Swap on={step >= 1} from={t("memo.visibility.private")} to={t("memo.visibility.public")} />
            </span>
            <EllipsisIcon className="mu-icon text-mu-text-secondary" />
          </span>
        </Meta>
        <p className="mu-body">
          {t("welcome.sample.share-memo")} <Tag>{t("welcome.sample.tag-ideas")}</Tag>
        </p>
        <div className={cn("mt-1 w-full border-t border-mu-line/70 pt-2", arrives(step >= 3))}>
          <div className="flex items-center gap-1.5 mu-caption">
            <UserAvatar className="size-4" name="alice" />
            <span className="font-medium text-mu-text">alice</span>
            <span className="text-mu-text-secondary">{t("welcome.sample.comment-age")}</span>
          </div>
          <p className="ps-[22px] mu-caption text-mu-text">{t("welcome.sample.comment")}</p>
        </div>
      </Card>
    </Scene>
  );
};
