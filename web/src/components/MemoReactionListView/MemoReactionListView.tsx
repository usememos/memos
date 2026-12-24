import { memo } from "react";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import { useReactionActions, useReactionGroups } from "./hooks";
import { ReactionPicker } from "./ReactionSelector";
import ReactionView from "./ReactionView";

const MemoReactionListView = ({ memo }: { memo: Memo }) => {
  const actions = useReactionActions({ memo });
  const groups = useReactionGroups(memo.reactions);
  const chips = Array.from(groups, ([reactionType, names]) => (
    <ReactionView key={reactionType} reactionType={reactionType} names={names} actions={actions} />
  ));
  // Wrap the picker with the last chip, keeping the picker mounted as the group changes.
  const last = actions.canReact ? chips.pop() : undefined;
  return (
    <div data-slot="memo-reactions" className="flex w-full flex-wrap items-center gap-1 select-none">
      {chips}
      {last && (
        <span className="inline-flex shrink-0 items-center gap-1">
          {last}
          <ReactionPicker actions={actions} />
        </span>
      )}
    </div>
  );
};

export default memo(MemoReactionListView);
