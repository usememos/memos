import { create } from "@bufbuild/protobuf";
import { fireEvent, render, screen } from "@testing-library/react";
import { Tooltip } from "@usememos/ui";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Inboxes from "@/pages/Inboxes";
import { type UserNotification, UserNotification_Status, UserNotificationSchema } from "@/types/proto/api/user_service_pb";

const state = vi.hoisted(() => ({
  notifications: [] as unknown[],
  filter: "all",
  archiveAll: vi.fn(),
}));

vi.mock("@/contexts/AppSidebarContext", () => ({ useAppSidebar: () => ({ inboxFilter: state.filter }) }));
vi.mock("@/hooks/useUserQueries", () => ({
  useNotifications: () => ({ data: state.notifications, isPending: false }),
  useArchiveNotifications: () => ({ isPending: false, mutate: state.archiveAll }),
  useArchiveNotification: () => ({ mutate: vi.fn() }),
  useDeleteNotification: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));

// Notifications with no payload: the page still lists them, as rows that can only be deleted.
const notification = (id: number, status: UserNotification_Status): UserNotification =>
  create(UserNotificationSchema, { name: `users/alice/notifications/${id}`, status });

const renderPage = () =>
  render(
    <MemoryRouter>
      <Tooltip.Provider>
        <Inboxes />
      </Tooltip.Provider>
    </MemoryRouter>,
  );

describe("Inbox page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.filter = "all";
    state.notifications = [
      notification(1, UserNotification_Status.UNREAD),
      notification(2, UserNotification_Status.ARCHIVED),
      notification(3, UserNotification_Status.UNREAD),
    ];
  });

  it("lists a notification it can't read as a row of its own", () => {
    renderPage();

    expect(screen.getByRole("heading", { level: 1, name: "common.inbox" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getAllByText("inbox.failed-to-load")).toHaveLength(3);
  });

  it("marks every unread notification as read at once", () => {
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: "inbox.mark-all-read" }));
    expect(state.archiveAll).toHaveBeenCalledWith(["users/alice/notifications/1", "users/alice/notifications/3"], expect.anything());
  });

  it("keeps the action in place, disabled, when nothing is unread", () => {
    state.notifications = [notification(2, UserNotification_Status.ARCHIVED)];
    renderPage();

    expect(screen.getByRole("button", { name: "inbox.mark-all-read" })).toBeDisabled();
  });

  it.each([
    ["unread", [1, 3]],
    ["archived", [2]],
  ])("narrows the list to the %s scope", (filter, ids) => {
    state.filter = filter;
    renderPage();

    expect(screen.getAllByRole("listitem")).toHaveLength(ids.length);
  });

  it.each([
    ["all", "inbox.no-notifications"],
    ["unread", "inbox.no-unread"],
    ["archived", "inbox.no-read"],
  ])("explains an empty %s scope", (filter, message) => {
    state.filter = filter;
    state.notifications = [];
    renderPage();

    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });
});
