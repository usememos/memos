import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { Tooltip } from "@usememos/ui";
import { BellIcon } from "lucide-react";
import type { PropsWithChildren } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import InboxRow from "@/components/Inbox/InboxRow";
import MemoSharePanel from "@/components/MemoDetailSidebar/MemoSharePanel";
import MemoFilters from "@/components/MemoFilters";
import { LinkMemoDialog } from "@/components/MemoMetadata/Relation/LinkMemoDialog";
import ConfigurationSection from "@/components/Settings/ConfigurationSection";
import { formatLimitValue } from "@/components/Settings/usageLimitValues";
import { MemoFilterProvider } from "@/contexts/MemoFilterContext";
import i18n from "@/i18n";
import { ConfigurationStatusSchema } from "@/types/proto/api/instance_service_pb";
import { MemoSchema, MemoShareSchema } from "@/types/proto/api/memo_service_pb";
import { UserNotification_Status, UserNotificationSchema, UserSchema } from "@/types/proto/api/user_service_pb";

// A fixed instant. Expected strings are computed from it with the same
// toLocale* call, so the assertions hold in any container timezone.
const STAMP = new Date(Date.UTC(2026, 11, 14, 9, 5));

const clients = vi.hoisted(() => ({
  listMemoShares: vi.fn(),
  createMemoShare: vi.fn(),
  deleteMemoShare: vi.fn(),
}));

const configurationStatus = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock("@/connect", () => ({ memoServiceClient: clients }));
vi.mock("@/lib/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() }, showErrorToast: vi.fn() }));
vi.mock("@/contexts/AppSidebarContext", () => ({ useAppSidebar: () => ({ setQuickFindOpen: vi.fn() }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => undefined }));
vi.mock("@/hooks/useUserQueries", () => ({
  useMemoViews: () => ({ data: [] }),
  useArchiveNotification: () => ({ mutateAsync: vi.fn() }),
  useDeleteNotification: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/hooks/useConfigurationQueries", () => ({ useConfigurationStatus: () => configurationStatus.value }));
vi.mock("@/components/UserAvatar", () => ({ default: () => null }));
vi.mock("@/components/MemoPreview", () => ({ MemoPreview: () => null }));

const wrapper = ({ children }: PropsWithChildren) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <Tooltip.Provider>{children}</Tooltip.Provider>
  </QueryClientProvider>
);

// Dates, times and numbers must follow the app locale (i18n.language), not the
// JavaScript runtime default locale. The environment default is en-US, so every
// assertion below fails on code that formats without a locale argument.
describe("locale-aware date, time and number formatting", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("hands inbox notification times to the relative-time element in the app locale", async () => {
    await i18n.changeLanguage("ja");
    const row = create(UserNotificationSchema, {
      name: "users/alice/notifications/1",
      senderUser: create(UserSchema, { name: "users/bob", username: "bob", displayName: "Bob" }),
      status: UserNotification_Status.UNREAD,
      createTime: timestampFromDate(STAMP),
    });

    const { container } = render(
      <MemoryRouter>
        <ul>
          <InboxRow notification={row} icon={BellIcon} headline="headline" />
        </ul>
      </MemoryRouter>,
      { wrapper },
    );

    const time = container.querySelector("relative-time");
    expect(time).toHaveAttribute("lang", "ja");
    expect(time).toHaveAttribute("datetime", STAMP.toISOString());
  });

  it("formats the share-link expiry date in the app locale", async () => {
    await i18n.changeLanguage("ja");
    const expireTime = new Date(Date.now() + 86_400_000);
    clients.listMemoShares.mockResolvedValue({
      memoShares: [create(MemoShareSchema, { name: "memos/1/shares/token", expireTime: timestampFromDate(expireTime) })],
    });

    render(<MemoSharePanel open onClose={vi.fn()} memoName="memos/1" />, { wrapper });

    await waitFor(() => expect(document.body.textContent).toContain(expireTime.toLocaleDateString("ja")));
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

  it("formats the date filter chip in the app locale", async () => {
    await i18n.changeLanguage("ja");

    render(
      <MemoryRouter initialEntries={["/?filter=displayTime:2026-08-02"]}>
        <MemoFilterProvider>
          <MemoFilters />
        </MemoFilterProvider>
      </MemoryRouter>,
      { wrapper },
    );

    expect(await screen.findByText("2026年8月2日")).toBeInTheDocument();
    await act(() => i18n.changeLanguage("en"));
    expect(screen.getByText("Aug 2, 2026")).toBeInTheDocument();
  });

  it("formats usage-limit counts in the app locale", async () => {
    await i18n.changeLanguage("de");

    expect(formatLimitValue("memoCount", 1234567n)).toBe(1234567n.toLocaleString("de"));
  });
});
