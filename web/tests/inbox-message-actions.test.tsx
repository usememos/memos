import { create } from "@bufbuild/protobuf";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import MemoCommentMessage from "@/components/Inbox/MemoCommentMessage";
import MemoMentionMessage from "@/components/Inbox/MemoMentionMessage";
import SpaceInvitationMessage from "@/components/Inbox/SpaceInvitationMessage";
import { SpaceMember_Role, SpaceSchema } from "@/types/proto/api/space_service_pb";
import {
  type UserNotification,
  UserNotification_MemoCommentPayloadSchema,
  UserNotification_MemoMentionPayloadSchema,
  UserNotification_SpaceInvitationPayload_InvitationState,
  UserNotification_SpaceInvitationPayloadSchema,
  UserNotification_Status,
  UserNotificationSchema,
} from "@/types/proto/api/user_service_pb";

vi.mock("@/lib/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() }, showErrorToast: vi.fn() }));
vi.mock("@/hooks/useUserQueries", () => ({
  useArchiveNotification: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useDeleteNotification: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));
vi.mock("@/hooks/useNavigateTo", () => ({ default: () => vi.fn() }));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => ({ name: "users/alice" }) }));
vi.mock("@/hooks/useSpaceQueries", () => ({
  useAcceptSpaceInvitation: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useDeclineSpaceInvitation: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));
vi.mock("@/contexts/SpaceContext", () => ({ useSpaceContext: () => ({ selectSpace: vi.fn() }) }));
vi.mock("@/components/UserAvatar", () => ({ default: () => null }));
vi.mock("@/utils/i18n", () => ({
  findNearestMatchedLanguage: (language: string) => language || "en",
  useTranslate: () => (key: string) => key,
}));

const PAYLOADS: Record<string, NonNullable<UserNotification["payload"]>> = {
  comment: {
    case: "memoComment",
    value: create(UserNotification_MemoCommentPayloadSchema, { memo: "memos/2", relatedMemo: "memos/1", memoSnippet: "comment" }),
  },
  mention: {
    case: "memoMention",
    value: create(UserNotification_MemoMentionPayloadSchema, { memo: "memos/2", memoSnippet: "mention" }),
  },
  invitation: {
    case: "spaceInvitation",
    value: create(UserNotification_SpaceInvitationPayloadSchema, {
      spaceInvitation: "spaces/design/invitations/alice",
      space: create(SpaceSchema, { name: "spaces/design", title: "Design" }),
      role: SpaceMember_Role.USER,
      state: UserNotification_SpaceInvitationPayload_InvitationState.ACCEPTED,
    }),
  },
};

const MESSAGES = {
  comment: MemoCommentMessage,
  mention: MemoMentionMessage,
  invitation: SpaceInvitationMessage,
};

const renderMessage = (kind: keyof typeof MESSAGES, status: UserNotification_Status, withPayload = true) => {
  const Message = MESSAGES[kind];
  const notification = create(UserNotificationSchema, {
    name: "users/alice/notifications/1",
    status,
    payload: withPayload ? PAYLOADS[kind] : undefined,
  });
  render(<Message notification={notification} />);
};

// A touch screen has no hover and a keyboard moves focus without it, so the action must not
// depend on hover alone: shown on a small screen, and on a larger one also when it has focus.
const expectReachableWithoutHover = (button: HTMLElement) => {
  expect(button).toHaveClass("opacity-100", "sm:opacity-0", "sm:group-hover:opacity-100", "sm:focus-visible:opacity-100");
  expect(button).not.toHaveClass("opacity-0");
};

describe("inbox message actions", () => {
  it.each(["comment", "mention", "invitation"] as const)("shows the archive action of an unread %s without hover", (kind) => {
    renderMessage(kind, UserNotification_Status.UNREAD);

    expectReachableWithoutHover(screen.getByTitle("common.archive"));
  });

  it.each(["comment", "mention", "invitation"] as const)("shows the delete action of a read %s without hover", (kind) => {
    renderMessage(kind, UserNotification_Status.ARCHIVED);

    expectReachableWithoutHover(screen.getByTitle("common.delete"));
  });

  it.each(["comment", "mention", "invitation"] as const)("shows the delete action of a %s that failed to load without hover", (kind) => {
    renderMessage(kind, UserNotification_Status.UNREAD, false);

    expectReachableWithoutHover(screen.getByTitle("common.delete"));
  });
});
