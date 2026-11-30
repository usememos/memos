import { useSpaceRole } from "@/contexts/SpaceContext";
import { State } from "@/types/proto/api/common_pb";
import { type Memo, Visibility } from "@/types/proto/api/memo_service_pb";
import { SpaceMember_Role } from "@/types/proto/api/space_service_pb";
import type { User } from "@/types/proto/api/user_service_pb";
import { canManageMemo } from "@/utils/user";

/** Author-level access or a content edit granted by the memo's own Space. */
export function useCanEditMemoContent(memo: Memo | undefined, user: User | undefined): boolean {
  const role = useSpaceRole(memo?.space);
  if (!memo || !user) return false;
  if (canManageMemo(memo, user)) return true;
  return (
    user.state !== State.ARCHIVED &&
    role === SpaceMember_Role.ADMIN &&
    memo.state === State.NORMAL &&
    (memo.visibility === Visibility.SPACE || memo.visibility === Visibility.PROTECTED || memo.visibility === Visibility.PUBLIC)
  );
}
