import { Badge, Button, Checkbox, Field, Input, Spinner, Tooltip } from "@usememos/ui";
import dayjs from "dayjs";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FlameIcon,
  PlusIcon,
  TargetIcon,
  Trash2Icon,
} from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import { useCreateGoal, useDeleteGoal, useGoalCompletions, useGoals, useSetGoalCompletion, useUpdateGoal } from "@/hooks/useGoalQueries";
import { showErrorToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { State } from "@/types/proto/api/common_pb";
import { useTranslate } from "@/utils/i18n";

const DATE_FORMAT = "YYYY-MM-DD";
const HISTORY_DAYS = 84; // 12 weeks

function intensityClass(ratio: number): string {
  if (ratio <= 0) return "bg-mu-surface-sunken";
  if (ratio < 0.5) return "bg-mu-accent/30";
  if (ratio < 1) return "bg-mu-accent/65";
  return "bg-mu-accent";
}

const Goals = () => {
  const t = useTranslate();
  const today = dayjs().format(DATE_FORMAT);
  const [selectedDate, setSelectedDate] = useState(today);
  const [viewState, setViewState] = useState<State>(State.NORMAL);
  const [newTitle, setNewTitle] = useState("");
  const [titleError, setTitleError] = useState<string | null>(null);

  const historyStartDate = useMemo(
    () =>
      dayjs(today)
        .subtract(HISTORY_DAYS - 1, "day")
        .format(DATE_FORMAT),
    [today],
  );

  const { data: goals = [], isLoading: goalsLoading } = useGoals(viewState, today);
  const { data: activeGoals = [] } = useGoals(State.NORMAL, today);
  const { data: completions = [], isLoading: completionsLoading } = useGoalCompletions(historyStartDate, today);

  const createGoal = useCreateGoal();
  const updateGoal = useUpdateGoal();
  const deleteGoal = useDeleteGoal();
  const setGoalCompletion = useSetGoalCompletion();

  const completionsByDate = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const item of completions) {
      let set = map.get(item.date);
      if (!set) {
        set = new Set<string>();
        map.set(item.date, set);
      }
      set.add(item.goal);
    }
    return map;
  }, [completions]);

  const completedTodaySet = completionsByDate.get(selectedDate) ?? new Set<string>();
  const completedCount = useMemo(
    () => activeGoals.filter((goal) => completedTodaySet.has(goal.name)).length,
    [activeGoals, completedTodaySet],
  );

  const historyDays = useMemo(() => {
    const days: { date: string; count: number; total: number; ratio: number }[] = [];
    const total = activeGoals.length;
    for (let i = HISTORY_DAYS - 1; i >= 0; i--) {
      const date = dayjs(today).subtract(i, "day").format(DATE_FORMAT);
      const set = completionsByDate.get(date);
      const count = set ? activeGoals.filter((goal) => set.has(goal.name)).length : 0;
      days.push({
        date,
        count,
        total,
        ratio: total > 0 ? count / total : 0,
      });
    }
    return days;
  }, [activeGoals, completionsByDate, today]);

  const handleCreateGoal = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed) {
      setTitleError(t("goals.error-title-required"));
      return;
    }
    setTitleError(null);
    try {
      await createGoal.mutateAsync({ title: trimmed, sortOrder: activeGoals.length });
      setNewTitle("");
    } catch {
      showErrorToast(t("goals.error-create"));
    }
  };

  const handleToggleCompletion = async (goalName: string, completed: boolean) => {
    try {
      await setGoalCompletion.mutateAsync({ name: goalName, date: selectedDate, completed });
    } catch {
      showErrorToast(t("goals.error-toggle"));
    }
  };

  const handleArchiveToggle = async (goalName: string, currentState: State) => {
    const nextState = currentState === State.ARCHIVED ? State.NORMAL : State.ARCHIVED;
    try {
      await updateGoal.mutateAsync({ name: goalName, state: nextState });
    } catch {
      showErrorToast(t("goals.error-update"));
    }
  };

  const handleDelete = async (goalName: string) => {
    try {
      await deleteGoal.mutateAsync(goalName);
    } catch {
      showErrorToast(t("goals.error-delete"));
    }
  };

  const isToday = selectedDate === today;
  const progressPercent = activeGoals.length > 0 ? Math.round((completedCount / activeGoals.length) * 100) : 0;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 pb-8">
      <header className="flex flex-wrap items-center justify-between gap-3 px-1">
        <div className="flex items-center gap-2">
          <TargetIcon className="mu-icon size-5 text-mu-text-secondary" />
          <h1 className="mu-heading text-mu-text">{t("goals.title")}</h1>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            aria-label={t("goals.previous-day")}
            icon={<ChevronLeftIcon />}
            onClick={() => setSelectedDate(dayjs(selectedDate).subtract(1, "day").format(DATE_FORMAT))}
          />
          <span className="mu-label min-w-28 text-center text-mu-text">{isToday ? t("goals.today") : selectedDate}</span>
          <Button
            variant="ghost"
            size="sm"
            disabled={isToday}
            aria-label={t("goals.next-day")}
            icon={<ChevronRightIcon />}
            onClick={() => setSelectedDate(dayjs(selectedDate).add(1, "day").format(DATE_FORMAT))}
          />
          {!isToday && (
            <Button variant="neutral" size="sm" onClick={() => setSelectedDate(today)}>
              {t("goals.today")}
            </Button>
          )}
        </div>
      </header>

      {activeGoals.length > 0 && (
        <section className="flex flex-col gap-2 rounded-mu-lg border border-mu-border bg-mu-surface p-4">
          <div className="flex items-center justify-between">
            <span className="mu-label text-mu-text">{t("goals.progress", { completed: completedCount, total: activeGoals.length })}</span>
            <span className="mu-caption text-mu-text-secondary">{progressPercent}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-mu-surface-sunken">
            <div className="h-full rounded-full bg-mu-accent transition-[width] duration-200" style={{ width: `${progressPercent}%` }} />
          </div>
        </section>
      )}

      {viewState === State.NORMAL && (
        <form onSubmit={handleCreateGoal} className="flex items-start gap-2">
          <Field.Root invalid={Boolean(titleError)} className="min-w-0 flex-1">
            <Input
              value={newTitle}
              onChange={(event) => {
                setNewTitle(event.target.value);
                if (titleError) setTitleError(null);
              }}
              placeholder={t("goals.new-placeholder")}
              aria-label={t("goals.new-placeholder")}
            />
            {titleError && <Field.Error>{titleError}</Field.Error>}
          </Field.Root>
          <Button type="submit" variant="primary" disabled={createGoal.isPending} icon={<PlusIcon />}>
            {t("goals.add")}
          </Button>
        </form>
      )}

      <div className="flex items-center gap-2">
        <Button variant={viewState === State.NORMAL ? "neutral" : "ghost"} size="sm" onClick={() => setViewState(State.NORMAL)}>
          {t("goals.active")}
        </Button>
        <Button variant={viewState === State.ARCHIVED ? "neutral" : "ghost"} size="sm" onClick={() => setViewState(State.ARCHIVED)}>
          {t("common.archived")}
        </Button>
      </div>

      <section className="flex flex-col gap-2">
        {goalsLoading ? (
          <div className="flex items-center justify-center py-8">
            <Spinner />
          </div>
        ) : goals.length === 0 ? (
          <p className="mu-body rounded-mu-lg border border-mu-border bg-mu-surface px-4 py-8 text-center text-mu-text-secondary">
            {viewState === State.ARCHIVED ? t("goals.empty-archived") : t("goals.empty")}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {goals.map((goal) => {
              const checked = completedTodaySet.has(goal.name);
              return (
                <li
                  key={goal.name}
                  className="flex items-center justify-between gap-3 rounded-mu-lg border border-mu-border bg-mu-surface px-3 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    {viewState === State.NORMAL && (
                      <Checkbox
                        checked={checked}
                        aria-label={goal.title}
                        onCheckedChange={(next) => handleToggleCompletion(goal.name, Boolean(next))}
                      />
                    )}
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className={cn("mu-body truncate text-mu-text", checked && "text-mu-text-secondary line-through")}>
                        {goal.title}
                      </span>
                      <span className="mu-caption text-mu-text-secondary">
                        {t("goals.best-streak", { count: goal.longestStreak })} ·{" "}
                        {t("goals.total-completions", { count: goal.totalCompletions })}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {goal.currentStreak > 0 && (
                      <Badge size="xs" icon={<FlameIcon />}>
                        {t("goals.streak", { count: goal.currentStreak })}
                      </Badge>
                    )}
                    <Tooltip.Root>
                      <Tooltip.Trigger
                        render={
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={viewState === State.ARCHIVED ? t("common.restore") : t("common.archive")}
                            icon={viewState === State.ARCHIVED ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
                            onClick={() => handleArchiveToggle(goal.name, goal.state)}
                          />
                        }
                      />
                      <Tooltip.Popup>{viewState === State.ARCHIVED ? t("common.restore") : t("common.archive")}</Tooltip.Popup>
                    </Tooltip.Root>
                    <Tooltip.Root>
                      <Tooltip.Trigger
                        render={
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={t("common.delete")}
                            icon={<Trash2Icon />}
                            onClick={() => handleDelete(goal.name)}
                          />
                        }
                      />
                      <Tooltip.Popup>{t("common.delete")}</Tooltip.Popup>
                    </Tooltip.Root>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3 rounded-mu-lg border border-mu-border bg-mu-surface p-4">
        <div className="flex items-center justify-between">
          <h2 className="mu-label text-mu-text">{t("goals.history")}</h2>
          <span className="mu-caption text-mu-text-secondary">{t("goals.history-window")}</span>
        </div>
        {completionsLoading ? (
          <div className="flex items-center justify-center py-4">
            <Spinner />
          </div>
        ) : (
          <div className="grid grid-flow-col grid-rows-7 gap-1 overflow-x-auto pb-1">
            {historyDays.map((day) => (
              <Tooltip.Root key={day.date}>
                <Tooltip.Trigger
                  render={
                    <button
                      type="button"
                      onClick={() => setSelectedDate(day.date)}
                      aria-label={`${day.date}: ${day.count}/${day.total}`}
                      className={cn(
                        "size-3.5 rounded-mu-sm border border-transparent mu-focus focus-visible:border-mu-focus",
                        intensityClass(day.ratio),
                        day.date === selectedDate && "border-mu-text",
                      )}
                    />
                  }
                />
                <Tooltip.Popup>{`${day.date} · ${day.count}/${day.total}`}</Tooltip.Popup>
              </Tooltip.Root>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

export default Goals;
