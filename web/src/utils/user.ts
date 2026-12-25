import { User, User_Role } from "@/types/proto/api/user_service_pb";

export const isSuperUser = (user: User | undefined) => {
  return user && user.role === User_Role.ADMIN;
};

/** Authority that does not depend on Space membership. */
export const isCreatorOrInstanceAdmin = (resource: { creator: string }, user: User | undefined): boolean => {
  return !!user && (resource.creator === user.name || !!isSuperUser(user));
};

/** Whether the user may change an attachment's content: its uploader, or an instance admin. */
export const canManageAttachment = (attachment: { creator: string }, user: User | undefined): boolean =>
  isCreatorOrInstanceAdmin(attachment, user);
