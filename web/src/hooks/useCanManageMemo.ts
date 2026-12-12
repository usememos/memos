import { useSpaceRole } from "@/contexts/SpaceContext";
import { State } from "@/types/proto/api/common_pb";
import { type Memo, Visibility } from "@/types/proto/api/memo_service_pb";
import { SpaceMember_Role } from "@/types/proto/api/space_service_pb";
import type { User } from "@/types/proto/api/user_service_pb";
import { isCreatorOrInstanceAdmin } from "@/utils/user";

export function useCanManageMemo(memo: Memo | undefined, user: User | undefined): boolean {
  const role = useSpaceRole(memo?.space);
  if (!memo || !user || user.state === State.ARCHIVED) return false;
  return (
    isCreatorOrInstanceAdmin(memo, user) ||
    (role === SpaceMember_Role.ADMIN &&
      memo.state === State.NORMAL &&
      (memo.visibility === Visibility.SPACE || memo.visibility === Visibility.PROTECTED || memo.visibility === Visibility.PUBLIC))
  );
}
