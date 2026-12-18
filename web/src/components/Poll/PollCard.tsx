import { Code, ConnectError } from "@connectrpc/connect";
import { Badge, Button, Checkbox, Radio, RadioGroup } from "@usememos/ui";
import { ChartBarIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { POLLS_ADDON_ID, useAddonEnabled } from "@/hooks/useAddonQueries";
import useCurrentUser from "@/hooks/useCurrentUser";
import { useMemoPoll, useVoteMemoPoll } from "@/hooks/usePollQueries";
import { handleError } from "@/lib/error";
import { type PollDefinition, pollResourceName } from "@/lib/poll";
import { showErrorToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useTranslate } from "@/utils/i18n";

interface PollCardProps {
  poll: PollDefinition;
  /** The memo the poll is in; without one (an unsaved preview) the poll shows its options only. */
  memoName?: string;
}

const sameSelection = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && [...a].sort().every((value, index) => value === [...b].sort()[index]);

/**
 * A poll block in a memo: the question, its options with the server's tally, and the viewer's vote.
 * Nothing on screen changes until the server has counted a vote. With the Polls addon off, results
 * stay readable and voting is closed.
 */
const PollCard = ({ poll, memoName }: PollCardProps) => {
  const t = useTranslate();
  const currentUser = useCurrentUser();
  const pollsEnabled = useAddonEnabled(POLLS_ADDON_ID);
  const name = memoName ? pollResourceName(memoName, poll.id) : "";
  const { data, isLoading, error } = useMemoPoll(name, Boolean(memoName));
  const vote = useVoteMemoPoll(name, poll);
  const saved = useMemo(() => data?.selectedOptionIndexes ?? [], [data]);
  const [selection, setSelection] = useState<number[]>([]);
  useEffect(() => setSelection(saved), [saved]);

  const canVote = Boolean(data?.canVote) && !vote.isPending;
  const total = data ? data.optionCounts.reduce((sum, count) => sum + count, 0) : 0;
  const errorCode = error instanceof ConnectError ? error.code : undefined;

  const submit = async (optionIndexes: number[]) => {
    try {
      await vote.mutateAsync(optionIndexes);
    } catch (err) {
      handleError(err, showErrorToast, { context: t("poll.vote-failed") });
      setSelection(saved);
    }
  };

  const toggle = (index: number, checked: boolean) =>
    setSelection((previous) =>
      checked ? [...previous.filter((value) => value !== index), index] : previous.filter((value) => value !== index),
    );

  const footer = (() => {
    if (!memoName) return t("poll.preview-hint");
    if (errorCode === Code.FailedPrecondition) return t("poll.copied-hint");
    if (errorCode === Code.NotFound) return t("poll.not-found");
    if (error) return t("poll.load-error");
    if (!pollsEnabled) return t("poll.disabled-hint");
    if (!currentUser) return t("poll.sign-in-hint");
    return undefined;
  })();

  const option = (label: string, index: number) => {
    const count = data?.optionCounts[index] ?? 0;
    const percent = total > 0 ? Math.round((count / total) * 100) : 0;
    const control =
      poll.type === "single" ? (
        <Radio value={index} disabled={!canVote} aria-label={label} />
      ) : (
        <Checkbox
          checked={selection.includes(index)}
          disabled={!canVote}
          onCheckedChange={(checked) => toggle(index, checked)}
          aria-label={label}
        />
      );
    return (
      <li key={index} className="relative overflow-hidden rounded-mu-md border border-mu-line">
        {data && <span aria-hidden className="absolute inset-y-0 start-0 bg-mu-well transition-none" style={{ width: `${percent}%` }} />}
        <label className={cn("relative flex items-center gap-2 px-3 py-1.5", canVote && "cursor-pointer")}>
          {data?.canVote && control}
          <span className="min-w-0 flex-1 break-words mu-body text-mu-text">{label}</span>
          {data && (
            <span className="shrink-0 mu-caption tabular-nums text-mu-text-secondary">
              {t("poll.option-count", { votes: count, percent })}
            </span>
          )}
        </label>
      </li>
    );
  };

  const options = <ul className="flex w-full flex-col gap-1.5">{poll.options.map(option)}</ul>;

  return (
    // The card sits inside a memo that opens on click; votes stay in the card.
    <div
      className="my-2 flex flex-col gap-2.5 rounded-mu-lg border border-mu-line bg-mu-surface px-4 py-3"
      onClick={(event) => event.stopPropagation()}
      onMouseUp={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      data-poll-id={poll.id}
    >
      <div className="flex min-w-0 items-start gap-2">
        <ChartBarIcon aria-hidden className="mu-icon-sm mt-0.5 shrink-0 text-mu-text-secondary" />
        <p className="min-w-0 flex-1 break-words mu-label text-mu-text">{poll.question}</p>
        <Badge tone="outline" size="xs">
          {poll.type === "multiple" ? t("poll.multiple-choice") : t("poll.single-choice")}
        </Badge>
      </div>
      {poll.type === "single" && data?.canVote ? (
        <RadioGroup
          className="w-full"
          aria-label={poll.question}
          value={selection[0] ?? null}
          onValueChange={(value) => {
            if (typeof value === "number") setSelection([value]);
          }}
        >
          {options}
        </RadioGroup>
      ) : (
        options
      )}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="mu-caption text-mu-text-secondary">
          {isLoading ? t("poll.loading") : (footer ?? t("poll.voter-count", { count: data?.voterCount ?? 0 }))}
        </span>
        {data?.canVote && (
          <div className="flex items-center gap-2">
            {saved.length > 0 && (
              <Button size="sm" variant="ghost" disabled={vote.isPending} onClick={() => void submit([])}>
                {t("poll.withdraw")}
              </Button>
            )}
            <Button
              size="sm"
              variant="neutral"
              loading={vote.isPending}
              disabled={selection.length === 0 || sameSelection(selection, saved)}
              onClick={() => void submit(selection)}
            >
              {saved.length > 0 ? t("poll.change-vote") : t("poll.vote")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};

export default PollCard;
