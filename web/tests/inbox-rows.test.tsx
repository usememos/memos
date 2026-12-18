import { create } from "@bufbuild/protobuf";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Tooltip } from "@usememos/ui";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MemoCommentRow from "@/components/Inbox/MemoCommentRow";
import MemoMentionRow from "@/components/Inbox/MemoMentionRow";
import SpaceInvitationRow from "@/components/Inbox/SpaceInvitationRow";
import { type Space, SpaceMember_Role, SpaceSchema } from "@/types/proto/api/space_service_pb";
import {
  type UserNotification,
  UserNotification_MemoCommentPayloadSchema,
  UserNotification_MemoMentionPayloadSchema,
  UserNotification_SpaceInvitationPayload_InvitationState,
  UserNotification_SpaceInvitationPayloadSchema,
  UserNotification_Status,
  UserNotificationSchema,
  UserSchema,
} from "@/types/proto/api/user_service_pb";

const state = vi.hoisted(() => ({
  acceptInvitation: vi.fn(),
  declineInvitation: vi.fn(),
  selectSpace: vi.fn(),
  archiveNotification: vi.fn(),
  deleteNotification: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/toast", () => ({
  toast: { add: (options: { title: string }) => state.toastSuccess(options.title), close: vi.fn() },
  showErrorToast: state.toastError,
}));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => ({ name: "users/alice" }) }));
vi.mock("@/hooks/useSpaceQueries", () => ({
  useAcceptSpaceInvitation: () => ({ isPending: false, mutateAsync: state.acceptInvitation }),
  useDeclineSpaceInvitation: () => ({ isPending: false, mutateAsync: state.declineInvitation }),
}));
vi.mock("@/contexts/SpaceContext", () => ({ useSpaceContext: () => ({ selectSpace: state.selectSpace }) }));
vi.mock("@/hooks/useUserQueries", () => ({
  useArchiveNotification: () => ({ mutateAsync: state.archiveNotification }),
  useDeleteNotification: () => ({ mutateAsync: state.deleteNotification }),
}));
vi.mock("@/components/UserAvatar", () => ({ default: () => <span aria-hidden data-testid="user-avatar" /> }));
vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  // A sentence keeps its placeholders, in English order, so a test reads who did what to which thing.
  useTranslate: () => (key: string, params?: Record<string, string>) =>
    params && "user" in params ? `${params.user} ${key} ${key.includes("memo") ? params.memo : params.space}` : key,
}));

const space: Space = create(SpaceSchema, { name: "spaces/design", title: "Design team", description: "Product design notes" });

const createNotification = (status = UserNotification_Status.UNREAD): UserNotification =>
  create(UserNotificationSchema, {
    name: "users/alice/notifications/7",
    sender: "users/bob",
    senderUser: create(UserSchema, { name: "users/bob", username: "bob", displayName: "Bob" }),
    status,
  });

const invitation = (invitationState: UserNotification_SpaceInvitationPayload_InvitationState, role = SpaceMember_Role.USER) =>
  create(UserNotification_SpaceInvitationPayloadSchema, {
    spaceInvitation: "spaces/design/invitations/alice",
    space,
    role,
    state: invitationState,
  });

const { PENDING, ACCEPTED } = UserNotification_SpaceInvitationPayload_InvitationState;

const renderRow = (row: ReactElement) =>
  render(
    <MemoryRouter>
      <Tooltip.Provider>
        <ul>{row}</ul>
      </Tooltip.Provider>
    </MemoryRouter>,
  );

const openRowMenu = async () => {
  fireEvent.click(screen.getByRole("button", { name: "common.more: Bob" }));
  await screen.findByRole("menu");
};

beforeEach(() => {
  vi.clearAllMocks();
  state.acceptInvitation.mockResolvedValue({ name: "spaces/design/members/alice" });
  state.declineInvitation.mockResolvedValue("spaces/design/invitations/alice");
  state.archiveNotification.mockResolvedValue(undefined);
  state.deleteNotification.mockResolvedValue("users/alice/notifications/7");
});

describe("SpaceInvitationRow", () => {
  it("asks for a decision while the invitation is pending, and opens nothing", async () => {
    renderRow(<SpaceInvitationRow notification={createNotification()} payload={invitation(PENDING)} space={space} />);

    expect(screen.getByRole("listitem")).toHaveTextContent("Bob inbox.invitation-to-space Design team");
    expect(screen.getByText("Product design notes")).toBeInTheDocument();
    expect(screen.getByText("inbox.unread")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Design team/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "setting.spaces.accept" }));
    await waitFor(() => expect(state.acceptInvitation).toHaveBeenCalledWith({ name: "spaces/design/invitations/alice" }));
    await waitFor(() => expect(state.toastSuccess).toHaveBeenCalledWith("setting.spaces.accept-success"));
  });

  it("declines the invitation from the inbox", async () => {
    renderRow(<SpaceInvitationRow notification={createNotification()} payload={invitation(PENDING)} space={space} />);

    fireEvent.click(screen.getByRole("button", { name: "setting.spaces.decline" }));
    await waitFor(() => expect(state.declineInvitation).toHaveBeenCalledWith({ name: "spaces/design/invitations/alice" }));
    expect(state.acceptInvitation).not.toHaveBeenCalled();
    await waitFor(() => expect(state.toastSuccess).toHaveBeenCalledWith("setting.spaces.decline-success"));
  });

  it("reports a failed accept without pretending it succeeded", async () => {
    state.acceptInvitation.mockRejectedValueOnce(new Error("space invitation not found"));
    renderRow(<SpaceInvitationRow notification={createNotification()} payload={invitation(PENDING)} space={space} />);

    fireEvent.click(screen.getByRole("button", { name: "setting.spaces.accept" }));
    await waitFor(() => expect(state.toastError).toHaveBeenCalled());
    expect(state.toastSuccess).not.toHaveBeenCalled();
  });

  it("opens the space once accepted, and names the admin role", () => {
    renderRow(
      <SpaceInvitationRow
        notification={createNotification(UserNotification_Status.ARCHIVED)}
        payload={invitation(ACCEPTED, SpaceMember_Role.ADMIN)}
        space={space}
      />,
    );

    expect(screen.getByText("inbox.space-invitation-accepted")).toBeInTheDocument();
    expect(screen.queryByText("inbox.unread")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "setting.spaces.accept" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Bob inbox.invitation-to-space-as-admin Design team" }));
    expect(state.selectSpace).toHaveBeenCalledWith(space);
    expect(state.archiveNotification).not.toHaveBeenCalled();
  });
});

describe("InboxRow menu", () => {
  it("marks an unread notification as read without a toast", async () => {
    renderRow(<SpaceInvitationRow notification={createNotification()} payload={invitation(PENDING)} space={space} />);

    await openRowMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "inbox.mark-read" }));
    expect(state.archiveNotification).toHaveBeenCalledWith("users/alice/notifications/7");
    expect(state.toastSuccess).not.toHaveBeenCalled();
    expect(state.toastError).not.toHaveBeenCalled();
  });

  it("reports a failed mark-as-read even after the row is gone", async () => {
    let fail: (error: Error) => void = () => {};
    state.archiveNotification.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    const payload = create(UserNotification_MemoCommentPayloadSchema, { memo: "memos/2", relatedMemo: "memos/1", memoSnippet: "Hi" });
    const { unmount } = renderRow(<MemoCommentRow notification={createNotification()} payload={payload} />);

    fireEvent.click(screen.getByRole("link"));
    unmount();
    fail(new Error("offline"));
    await waitFor(() => expect(state.toastError).toHaveBeenCalled());
  });

  it("reports a failed delete", async () => {
    state.deleteNotification.mockRejectedValueOnce(new Error("offline"));
    renderRow(<SpaceInvitationRow notification={createNotification()} payload={invitation(PENDING)} space={space} />);

    await openRowMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "common.delete" }));
    await waitFor(() => expect(state.toastError).toHaveBeenCalled());
  });

  it("deletes a notification, and offers no mark-as-read once it is read", async () => {
    renderRow(
      <SpaceInvitationRow
        notification={createNotification(UserNotification_Status.ARCHIVED)}
        payload={invitation(ACCEPTED)}
        space={space}
      />,
    );

    await openRowMenu();
    expect(screen.queryByRole("menuitem", { name: "inbox.mark-read" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "common.delete" }));
    expect(state.deleteNotification).toHaveBeenCalledWith("users/alice/notifications/7");
  });
});

describe("MemoCommentRow", () => {
  const comment = (memoSnippet: string, relatedMemoSnippet = "Reading list") =>
    create(UserNotification_MemoCommentPayloadSchema, { memo: "memos/2", relatedMemo: "memos/1", memoSnippet, relatedMemoSnippet });

  it("names the memo, shows the comment, and marks itself read when opened", () => {
    renderRow(<MemoCommentRow notification={createNotification()} payload={comment("Add Piranesi")} />);

    const link = screen.getByRole("link", { name: "Bob inbox.comment-on-memo Reading list" });
    expect(link).toHaveAttribute("href", "/memos/1");
    expect(screen.getByText("Add Piranesi")).toBeInTheDocument();

    fireEvent.click(link);
    expect(state.archiveNotification).toHaveBeenCalledWith("users/alice/notifications/7");
  });

  it("says so when the comment or the memo has no text", () => {
    renderRow(<MemoCommentRow notification={createNotification()} payload={comment("", "")} />);

    expect(screen.getByRole("link")).toHaveTextContent("inbox.comment-on-your-memo");
    expect(screen.getByText("inbox.no-text-comment")).toBeInTheDocument();
  });
});

describe("MemoMentionRow", () => {
  it("opens the memo that mentions the reader", () => {
    const payload = create(UserNotification_MemoMentionPayloadSchema, { memo: "memos/2", memoSnippet: "Dinner on Friday?" });
    renderRow(<MemoMentionRow notification={createNotification()} payload={payload} />);

    expect(screen.getByRole("link")).toHaveAttribute("href", "/memos/2");
    expect(screen.getByRole("link")).toHaveTextContent("inbox.mention-in-memo");
    expect(screen.getByText("Dinner on Friday?")).toBeInTheDocument();
  });

  it("opens the parent memo when the mention is in a comment", () => {
    const payload = create(UserNotification_MemoMentionPayloadSchema, {
      memo: "memos/3",
      relatedMemo: "memos/1",
      memoSnippet: "Can you take this?",
      relatedMemoSnippet: "Draft agenda",
    });
    renderRow(<MemoMentionRow notification={createNotification()} payload={payload} />);

    const link = screen.getByRole("link", { name: "Bob inbox.mention-in-comment-on-memo Draft agenda" });
    expect(link).toHaveAttribute("href", "/memos/1");
    expect(screen.getByText("Can you take this?")).toBeInTheDocument();
  });
});
