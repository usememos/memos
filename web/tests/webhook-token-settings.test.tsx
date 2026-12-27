import { Code, ConnectError } from "@connectrpc/connect";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AccessTokenSection from "@/components/Settings/AccessTokenSection";
import WebhookSection from "@/components/Settings/WebhookSection";
import { reportReachable, reportUnreachable } from "@/lib/offline/reachability";

const clients = vi.hoisted(() => ({
  listUserWebhooks: vi.fn(),
  deleteUserWebhook: vi.fn(),
  listPersonalAccessTokens: vi.fn(),
  deletePersonalAccessToken: vi.fn(),
}));
const currentUser = vi.hoisted(() => ({ name: "users/alice" }));
const showErrorToast = vi.hoisted(() => vi.fn());

vi.mock("@/connect", () => ({ userServiceClient: clients }));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => currentUser }));
vi.mock("@/lib/toast", () => ({ showErrorToast, toast: { add: vi.fn() } }));
vi.mock("@/utils/i18n", () => ({
  translate: (key: string) => key,
  useTranslate: () => (key: string) => key,
}));

const confirmDelete = async () => {
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "common.delete" }));
  return dialog;
};

describe("webhook and access token settings", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    showErrorToast.mockReset();
    for (const client of Object.values(clients)) {
      client.mockReset();
    }
  });

  it("reports a refused webhook list, but not while the app is offline or after its page was left", async () => {
    clients.listUserWebhooks.mockRejectedValue(new ConnectError("too many requests, try again later", Code.ResourceExhausted));

    render(<WebhookSection />).unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));
    reportUnreachable();
    render(<WebhookSection />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(showErrorToast).not.toHaveBeenCalled();

    reportReachable();
    render(<WebhookSection />);
    await waitFor(() => expect(showErrorToast).toHaveBeenCalledWith("too many requests, try again later"));
  });

  it("reports a refused webhook deletion and keeps the dialog open", async () => {
    clients.listUserWebhooks.mockResolvedValue({
      webhooks: [{ name: "users/alice/webhooks/deploy", displayName: "Deploy", url: "https://example.com/webhook" }],
    });
    clients.deleteUserWebhook.mockRejectedValue(new ConnectError("webhook not found", Code.NotFound));

    render(<WebhookSection />);
    fireEvent.click(await screen.findByRole("button", { name: "common.delete: Deploy" }));
    const dialog = await confirmDelete();

    await waitFor(() => expect(showErrorToast).toHaveBeenCalledWith("webhook not found"));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "common.cancel" })).toBeEnabled());
    expect(dialog).toBeVisible();
  });

  it("reports a refused access token deletion and keeps the dialog open", async () => {
    clients.listPersonalAccessTokens.mockResolvedValue({
      personalAccessTokens: [{ name: "users/alice/personalAccessTokens/cli", description: "CLI" }],
    });
    clients.deletePersonalAccessToken.mockRejectedValue(new ConnectError("too many requests, try again later", Code.ResourceExhausted));

    render(<AccessTokenSection />);
    fireEvent.click(await screen.findByRole("button", { name: "common.delete" }));
    const dialog = await confirmDelete();

    await waitFor(() => expect(showErrorToast).toHaveBeenCalledWith("too many requests, try again later"));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "common.cancel" })).toBeEnabled());
    expect(dialog).toBeVisible();
  });
});
