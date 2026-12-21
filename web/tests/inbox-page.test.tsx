import { create } from "@bufbuild/protobuf";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Tooltip } from "@usememos/ui";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Inboxes from "@/pages/Inboxes";
import { type UserNotification, UserNotification_Status, UserNotificationSchema } from "@/types/proto/api/user_service_pb";

const state = vi.hoisted(() => ({
  notifications: [] as unknown[],
  filter: "all",
  isError: false,
  isFetching: false,
  refetch: vi.fn(),
  archiveAll: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/contexts/AppSidebarContext", () => ({ useAppSidebar: () => ({ inboxFilter: state.filter }) }));
vi.mock("@/hooks/useUserQueries", () => ({
  useNotifications: () => ({
    data: state.notifications,
    isPending: false,
    isError: state.isError,
    isFetching: state.isFetching,
    refetch: state.refetch,
  }),
  useArchiveNotifications: () => ({ isPending: false, mutateAsync: state.archiveAll }),
  useArchiveNotification: () => ({ mutateAsync: vi.fn() }),
  useDeleteNotification: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/lib/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() }, showErrorToast: state.toastError }));
vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));

// Notifications with no payload: the page still lists them, as rows that can only be deleted.
const notification = (id: number, status: UserNotification_Status): UserNotification =>
  create(UserNotificationSchema, { name: `users/alice/notifications/${id}`, status });

const page = () => (
  <MemoryRouter>
    <Tooltip.Provider>
      <Inboxes />
    </Tooltip.Provider>
  </MemoryRouter>
);

const renderPage = () => render(page());

describe("Inbox page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.archiveAll.mockResolvedValue(undefined);
    state.filter = "all";
    state.isError = false;
    state.isFetching = false;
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

  it("offers a retry instead of an empty inbox when loading fails", () => {
    state.notifications = [];
    state.isError = true;
    renderPage();

    expect(screen.queryByText("inbox.no-notifications")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    expect(state.refetch).toHaveBeenCalledOnce();
  });

  it("disables Retry during a refresh and re-enables it after another failure", () => {
    state.notifications = [];
    state.isError = true;
    const { rerender } = renderPage();
    const retry = screen.getByRole("button", { name: "common.retry" });

    fireEvent.click(retry);
    expect(state.refetch).toHaveBeenCalledWith({ cancelRefetch: false });

    state.isFetching = true;
    rerender(page());
    expect(retry).toBeDisabled();
    fireEvent.click(retry);
    expect(state.refetch).toHaveBeenCalledOnce();

    state.isFetching = false;
    rerender(page());
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    expect(state.refetch).toHaveBeenCalledTimes(2);
  });

  it("keeps cached notifications visible after a failed refresh", () => {
    state.isError = true;
    renderPage();

    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("marks every unread notification as read at once", () => {
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: "inbox.mark-all-read" }));
    expect(state.archiveAll).toHaveBeenCalledWith(["users/alice/notifications/1", "users/alice/notifications/3"]);
    expect(state.toastError).not.toHaveBeenCalled();
  });

  it("reports a failure to mark them all as read", async () => {
    state.archiveAll.mockRejectedValueOnce(new Error("offline"));
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: "inbox.mark-all-read" }));
    await waitFor(() => expect(state.toastError).toHaveBeenCalled());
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
