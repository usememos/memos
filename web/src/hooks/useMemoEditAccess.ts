import { useSpaceRole } from "@/contexts/SpaceContext";
import { State } from "@/types/proto/api/common_pb";
import { type Memo, Visibility } from "@/types/proto/api/memo_service_pb";
import { SpaceMember_Role } from "@/types/proto/api/space_service_pb";
import type { User } from "@/types/proto/api/user_service_pb";
import { canManageMemo } from "@/utils/user";

export type MemoEditAccess = "none" | "content" | "full";

/** Only authors and instance admins can manage more than the memo's text. */
export function useMemoEditAccess(memo: Memo | undefined, user: User | undefined): MemoEditAccess {
  const role = useSpaceRole(memo?.space);
  if (!memo || !user) return "none";
  if (canManageMemo(memo, user)) return "full";
  if (
    user.state !== State.ARCHIVED &&
    role === SpaceMember_Role.ADMIN &&
    memo.state === State.NORMAL &&
    (memo.visibility === Visibility.SPACE || memo.visibility === Visibility.PROTECTED || memo.visibility === Visibility.PUBLIC)
  ) {
    return "content";
  }
  return "none";
}
