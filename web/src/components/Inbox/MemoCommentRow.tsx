import { MessageCircleIcon } from "lucide-react";
import MemoSnippet from "@/components/MemoSnippet";
import type { UserNotification, UserNotification_MemoCommentPayload } from "@/types/proto/api/user_service_pb";
import { useTranslate } from "@/utils/i18n";
import InboxRow, { InboxSentence } from "./InboxRow";

interface Props {
  notification: UserNotification;
  payload: UserNotification_MemoCommentPayload;
}

/** Someone commented on the reader's memo: the headline names the memo, the body is the comment. */
const MemoCommentRow = ({ notification, payload }: Props) => {
  const t = useTranslate();
  return (
    <InboxRow
      notification={notification}
      icon={MessageCircleIcon}
      to={`/${payload.relatedMemo}`}
      headline={
        payload.relatedMemoSnippet ? (
          <InboxSentence
            message="inbox.comment-on-memo"
            notification={notification}
            memo={<MemoSnippet memo={payload.relatedMemo}>{payload.relatedMemoSnippet}</MemoSnippet>}
          />
        ) : (
          <InboxSentence message="inbox.comment-on-your-memo" notification={notification} />
        )
      }
      body={payload.memoSnippet ? <MemoSnippet memo={payload.memo}>{payload.memoSnippet}</MemoSnippet> : t("inbox.no-text-comment")}
      quiet={!payload.memoSnippet}
    />
  );
};

export default MemoCommentRow;
