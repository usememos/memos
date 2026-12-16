import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { Tooltip } from "@usememos/ui";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import MemoCommentMessage from "@/components/Inbox/MemoCommentMessage";
import MemoMentionMessage from "@/components/Inbox/MemoMentionMessage";
import SpaceInvitationMessage from "@/components/Inbox/SpaceInvitationMessage";
import MemoSharePanel from "@/components/MemoDetailSidebar/MemoSharePanel";
import { LinkMemoDialog } from "@/components/MemoMetadata/Relation/LinkMemoDialog";
import ConfigurationSection from "@/components/Settings/ConfigurationSection";
import { formatLimitValue } from "@/components/Settings/usageLimitValues";
import i18n from "@/i18n";
import { ConfigurationStatusSchema } from "@/types/proto/api/instance_service_pb";
import { MemoSchema, MemoShareSchema } from "@/types/proto/api/memo_service_pb";
import { SpaceMember_Role, SpaceSchema } from "@/types/proto/api/space_service_pb";
import {
  type UserNotification,
  UserNotification_MemoCommentPayloadSchema,
  UserNotification_MemoMentionPayloadSchema,
  UserNotification_SpaceInvitationPayload_InvitationState,
  UserNotification_SpaceInvitationPayloadSchema,
  UserNotification_Status,
  UserNotification_Type,
  UserNotificationSchema,
  UserSchema,
} from "@/types/proto/api/user_service_pb";

// A fixed instant. Expected strings are computed from it with the same
// toLocale* call, so the assertions hold in any container timezone.
const STAMP = new Date(Date.UTC(2026, 11, 14, 9, 5));
const DATE_OPTS = { month: "short", day: "numeric" } as const;
const TIME_OPTS = { hour: "2-digit", minute: "2-digit" } as const;

const clients = vi.hoisted(() => ({
  listMemoShares: vi.fn(),
  createMemoShare: vi.fn(),
  deleteMemoShare: vi.fn(),
}));

const configurationStatus = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock("@/connect", () => ({ memoServiceClient: clients }));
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
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ userTagsSetting: undefined }) }));
vi.mock("@/hooks/useConfigurationQueries", () => ({ useConfigurationStatus: () => configurationStatus.value }));
vi.mock("@/components/UserAvatar", () => ({ default: () => null }));
vi.mock("@/components/MemoPreview", () => ({ MemoPreview: () => null }));

const wrapper = ({ children }: PropsWithChildren) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <Tooltip.Provider>{children}</Tooltip.Provider>
  </QueryClientProvider>
);

const notification = (payload: UserNotification["payload"], type: UserNotification_Type): UserNotification =>
  create(UserNotificationSchema, {
    name: "users/alice/notifications/1",
    sender: "users/bob",
    senderUser: create(UserSchema, { name: "users/bob", username: "bob", displayName: "Bob" }),
    status: UserNotification_Status.UNREAD,
    type,
    createTime: timestampFromDate(STAMP),
    payload,
  });

// Dates, times and numbers must follow the app locale (i18n.language), not the
// JavaScript runtime default locale. The environment default is en-US, so every
// assertion below fails on code that formats without a locale argument.
describe("locale-aware date, time and number formatting", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("formats inbox notification timestamps in the app locale", async () => {
    await i18n.changeLanguage("ja");
    const expectedDate = STAMP.toLocaleDateString("ja", DATE_OPTS);
    const expectedTime = STAMP.toLocaleTimeString("ja", TIME_OPTS);

    const comment = notification(
      {
        case: "memoComment",
        value: create(UserNotification_MemoCommentPayloadSchema, {
          memo: "memos/2",
          relatedMemo: "memos/1",
          memoSnippet: "comment",
          relatedMemoSnippet: "memo",
        }),
      },
      UserNotification_Type.MEMO_COMMENT,
    );
    const mention = notification(
      {
        case: "memoMention",
        value: create(UserNotification_MemoMentionPayloadSchema, { memo: "memos/2", memoSnippet: "mention" }),
      },
      UserNotification_Type.MEMO_MENTION,
    );
    const invitation = notification(
      {
        case: "spaceInvitation",
        value: create(UserNotification_SpaceInvitationPayloadSchema, {
          spaceInvitation: "spaces/design/invitations/alice",
          space: create(SpaceSchema, { name: "spaces/design", title: "Design" }),
          role: SpaceMember_Role.USER,
          state: UserNotification_SpaceInvitationPayload_InvitationState.PENDING,
        }),
      },
      UserNotification_Type.SPACE_INVITATION,
    );

    for (const component of [
      <MemoCommentMessage key="comment" notification={comment} />,
      <MemoMentionMessage key="mention" notification={mention} />,
      <SpaceInvitationMessage key="invitation" notification={invitation} />,
    ]) {
      const { container, unmount } = render(component, { wrapper });
      expect(container.textContent).toContain(expectedDate);
      expect(container.textContent).toContain(expectedTime);
      unmount();
    }
  });

  it("formats the share-link expiry date in the app locale", async () => {
    await i18n.changeLanguage("ja");
    clients.listMemoShares.mockResolvedValue({
      memoShares: [create(MemoShareSchema, { name: "memos/1/shares/token", expireTime: timestampFromDate(STAMP) })],
    });

    render(<MemoSharePanel open onClose={vi.fn()} memoName="memos/1" />, { wrapper });

    await waitFor(() => expect(document.body.textContent).toContain(STAMP.toLocaleDateString("ja")));
  });

  it("formats the linkable memo timestamp in the app locale", async () => {
    await i18n.changeLanguage("ja");
    const memo = create(MemoSchema, { name: "memos/1", content: "hello", createTime: timestampFromDate(STAMP) });

    render(
      <LinkMemoDialog
        open
        onOpenChange={vi.fn()}
        searchText=""
        onSearchChange={vi.fn()}
        filteredMemos={[memo]}
        isFetching={false}
        onSelectMemo={vi.fn()}
        isAlreadyLinked={() => false}
      />,
      { wrapper },
    );

    await waitFor(() => expect(document.body.textContent).toContain(STAMP.toLocaleString("ja")));
  });

  it("formats the configuration last-applied timestamp in the app locale", async () => {
    await i18n.changeLanguage("ja");
    configurationStatus.value = create(ConfigurationStatusSchema, {
      serial: 1n,
      applyTime: timestampFromDate(STAMP),
      appliedBy: "users/alice",
      version: "1",
    });

    render(<ConfigurationSection />, { wrapper });

    expect(screen.getByText(STAMP.toLocaleString("ja"))).toBeInTheDocument();
  });

  it("formats usage-limit counts in the app locale", async () => {
    await i18n.changeLanguage("de");

    expect(formatLimitValue("memoCount", 1234567n)).toBe(1234567n.toLocaleString("de"));
  });
});
