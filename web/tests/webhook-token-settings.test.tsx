import { Code, ConnectError } from "@connectrpc/connect";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AccessTokenSection from "@/components/Settings/AccessTokenSection";
import WebhookSection from "@/components/Settings/WebhookSection";
import { TransportError } from "@/lib/offline/reachability";

const clients = vi.hoisted(() => ({
  listUserWebhooks: vi.fn(),
  createUserWebhook: vi.fn(),
  getUserWebhookSigningSecret: vi.fn(),
  updateUserWebhook: vi.fn(),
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

  it("reports a refused webhook list", async () => {
    clients.listUserWebhooks.mockRejectedValue(new ConnectError("too many requests, try again later", Code.ResourceExhausted));

    render(<WebhookSection />);

    await waitFor(() => expect(showErrorToast).toHaveBeenCalledWith("too many requests, try again later"));
  });

  it("leaves a webhook list that got no answer to the offline status", async () => {
    clients.listUserWebhooks.mockRejectedValue(new TransportError(new TypeError("Failed to fetch")));

    render(<WebhookSection />);

    await waitFor(() => expect(clients.listUserWebhooks).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(showErrorToast).not.toHaveBeenCalled();
  });

  it("does not report a refused webhook list after the page is left", async () => {
    let refuse: (error: unknown) => void = () => {};
    clients.listUserWebhooks.mockReturnValue(
      new Promise((_, reject) => {
        refuse = reject;
      }),
    );

    const { unmount } = render(<WebhookSection />);
    await waitFor(() => expect(clients.listUserWebhooks).toHaveBeenCalled());
    unmount();
    refuse(new ConnectError("too many requests, try again later", Code.ResourceExhausted));

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(showErrorToast).not.toHaveBeenCalled();
  });

  it("reports a refused webhook list after creating a webhook", async () => {
    clients.listUserWebhooks.mockResolvedValueOnce({ webhooks: [] });
    clients.listUserWebhooks.mockRejectedValue(new ConnectError("too many requests, try again later", Code.ResourceExhausted));
    clients.createUserWebhook.mockResolvedValue({ name: "users/alice/webhooks/deploy" });
    clients.getUserWebhookSigningSecret.mockResolvedValue({ signingSecret: "whsec_test" });

    render(<WebhookSection />);
    fireEvent.click(screen.getByRole("button", { name: "common.create" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByPlaceholderText("setting.webhook.create-dialog.an-easy-to-remember-name"), {
      target: { value: "Deploy" },
    });
    fireEvent.change(within(dialog).getByPlaceholderText("setting.webhook.create-dialog.url-example-post-receive"), {
      target: { value: "https://example.com/webhook" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "common.create" }));
    await within(dialog).findByDisplayValue("whsec_test");
    expect(showErrorToast).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getAllByRole("button", { name: "common.close" })[0]);

    await waitFor(() => expect(showErrorToast).toHaveBeenCalledWith("too many requests, try again later"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("reports a refused webhook list after editing a webhook", async () => {
    clients.listUserWebhooks.mockResolvedValue({
      webhooks: [{ name: "users/alice/webhooks/deploy", displayName: "Deploy", url: "https://example.com/webhook" }],
    });
    clients.updateUserWebhook.mockImplementation(async () => {
      clients.listUserWebhooks.mockRejectedValue(new ConnectError("too many requests, try again later", Code.ResourceExhausted));
      return {};
    });

    render(<WebhookSection />);
    fireEvent.click(await screen.findByRole("button", { name: "common.edit: Deploy" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByDisplayValue("Deploy");
    fireEvent.click(within(dialog).getByRole("button", { name: "common.save" }));

    await waitFor(() => expect(showErrorToast).toHaveBeenCalledWith("too many requests, try again later"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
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
