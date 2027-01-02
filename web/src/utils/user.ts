import { State } from "@/types/proto/api/common_pb";
import { type Memo, Visibility } from "@/types/proto/api/memo_service_pb";
import { User, User_Role } from "@/types/proto/api/user_service_pb";

export const isSuperUser = (user: User | undefined) => {
  return user && user.role === User_Role.ADMIN;
};

/** Authority that does not depend on Space membership. */
export const isCreatorOrInstanceAdmin = (resource: { creator: string }, user: User | undefined): boolean => {
  return !!user && (resource.creator === user.name || !!isSuperUser(user));
};

/** Whether the user may create and revoke the memo's share links. A comment, an archived memo and a Space-only memo have none. */
export const canManageMemoShares = (memo: Memo, user: User | undefined): boolean =>
  !memo.parent && isCreatorOrInstanceAdmin(memo, user) && memo.state === State.NORMAL && memo.visibility !== Visibility.SPACE;

/** Whether the user may change an attachment's content: its uploader, or an instance admin. */
export const canManageAttachment = (attachment: { creator: string }, user: User | undefined): boolean =>
  isCreatorOrInstanceAdmin(attachment, user);
