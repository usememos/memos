import { AtSignIcon } from "lucide-react";
import MemoSnippet from "@/components/MemoSnippet";
import type { UserNotification, UserNotification_MemoMentionPayload } from "@/types/proto/api/user_service_pb";
import { useTranslate } from "@/utils/i18n";
import InboxRow, { InboxSentence } from "./InboxRow";

interface Props {
  notification: UserNotification;
  payload: UserNotification_MemoMentionPayload;
}

/**
 * Someone mentioned the reader. In a memo, the body is that memo; in a comment, the headline
 * names the memo it is on and the body is the comment.
 */
const MemoMentionRow = ({ notification, payload }: Props) => {
  const t = useTranslate();
  const inComment = Boolean(payload.relatedMemo);
  const emptyBody = inComment ? t("inbox.no-text-comment") : t("inbox.no-text-memo");
  return (
    <InboxRow
      notification={notification}
      icon={AtSignIcon}
      to={`/${payload.relatedMemo || payload.memo}`}
      headline={
        !inComment ? (
          <InboxSentence message="inbox.mention-in-memo" notification={notification} />
        ) : payload.relatedMemoSnippet ? (
          <InboxSentence
            message="inbox.mention-in-comment-on-memo"
            notification={notification}
            memo={<MemoSnippet memo={payload.relatedMemo}>{payload.relatedMemoSnippet}</MemoSnippet>}
          />
        ) : (
          <InboxSentence message="inbox.mention-in-comment" notification={notification} />
        )
      }
      body={payload.memoSnippet ? <MemoSnippet memo={payload.memo}>{payload.memoSnippet}</MemoSnippet> : emptyBody}
      quiet={!payload.memoSnippet}
    />
  );
};

export default MemoMentionRow;
