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

const deploy = { name: "users/alice/webhooks/deploy", displayName: "Deploy", url: "https://example.com/webhook" };
const backup = { name: "users/alice/webhooks/backup", displayName: "Backup", url: "https://example.com/backup" };
const noAnswer = () => new TransportError(new TypeError("Failed to fetch"));
const refusal = () => new ConnectError("too many requests, try again later", Code.ResourceExhausted);

const createWebhook = async () => {
  clients.createUserWebhook.mockResolvedValue({ name: "users/alice/webhooks/deploy" });
  clients.getUserWebhookSigningSecret.mockResolvedValue({ signingSecret: "whsec_test" });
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
};

const editWebhook = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "common.edit: Deploy" }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByDisplayValue("Deploy");
  fireEvent.click(within(dialog).getByRole("button", { name: "common.save" }));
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
    clients.listUserWebhooks.mockRejectedValue(refusal());

    render(<WebhookSection />);
    await createWebhook();

    await waitFor(() => expect(showErrorToast).toHaveBeenCalledWith("too many requests, try again later"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("reports a refused webhook list after editing a webhook", async () => {
    clients.listUserWebhooks.mockResolvedValue({ webhooks: [deploy] });
    clients.updateUserWebhook.mockImplementation(async () => {
      clients.listUserWebhooks.mockRejectedValue(refusal());
      return {};
    });

    render(<WebhookSection />);
    await editWebhook();

    await waitFor(() => expect(showErrorToast).toHaveBeenCalledWith("too many requests, try again later"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("leaves a reload that got no answer after creating a webhook to the offline status", async () => {
    clients.listUserWebhooks.mockResolvedValueOnce({ webhooks: [] });
    clients.listUserWebhooks.mockRejectedValue(noAnswer());

    render(<WebhookSection />);
    await createWebhook();

    await waitFor(() => expect(clients.listUserWebhooks).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(showErrorToast).not.toHaveBeenCalled();
  });

  it("leaves a reload that got no answer after editing a webhook to the offline status", async () => {
    clients.listUserWebhooks.mockResolvedValue({ webhooks: [deploy] });
    clients.updateUserWebhook.mockImplementation(async () => {
      clients.listUserWebhooks.mockClear().mockRejectedValue(noAnswer());
      return {};
    });

    render(<WebhookSection />);
    await editWebhook();

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(clients.listUserWebhooks).toHaveBeenCalledTimes(1);
    expect(showErrorToast).not.toHaveBeenCalled();
  });

  it("does not report a refused list after creating a webhook and leaving the page", async () => {
    const reload = Promise.withResolvers();
    clients.listUserWebhooks.mockResolvedValueOnce({ webhooks: [] });
    clients.listUserWebhooks.mockReturnValue(reload.promise);

    const { unmount } = render(<WebhookSection />);
    await createWebhook();
    await waitFor(() => expect(clients.listUserWebhooks).toHaveBeenCalledTimes(2));
    unmount();
    reload.reject(refusal());

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(showErrorToast).not.toHaveBeenCalled();
  });

  it("does not report a refused list after editing a webhook and leaving the page", async () => {
    const reload = Promise.withResolvers();
    clients.listUserWebhooks.mockResolvedValue({ webhooks: [deploy] });
    clients.updateUserWebhook.mockImplementation(async () => {
      clients.listUserWebhooks.mockClear().mockReturnValue(reload.promise);
      return {};
    });

    const { unmount } = render(<WebhookSection />);
    await editWebhook();
    await waitFor(() => expect(clients.updateUserWebhook).toHaveBeenCalled());
    await waitFor(() => expect(clients.listUserWebhooks).toHaveBeenCalled());
    unmount();
    reload.reject(refusal());

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(showErrorToast).not.toHaveBeenCalled();
  });

  it("keeps a deleted webhook out of a list requested before the deletion", async () => {
    const reload = Promise.withResolvers();
    clients.listUserWebhooks.mockResolvedValueOnce({ webhooks: [backup] });
    clients.listUserWebhooks.mockReturnValue(reload.promise);
    clients.deleteUserWebhook.mockResolvedValue({});

    render(<WebhookSection />);
    await screen.findByText("Backup");
    await createWebhook();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "common.delete: Backup" }));
    await confirmDelete();
    await waitFor(() => expect(screen.queryByText("Backup")).not.toBeInTheDocument());
    reload.resolve({ webhooks: [backup, deploy] });

    expect(await screen.findByText("Deploy")).toBeInTheDocument();
    expect(screen.queryByText("Backup")).not.toBeInTheDocument();
  });

  it("keeps a deleted webhook out of a list answered just before the deletion", async () => {
    const reload = Promise.withResolvers();
    const deletion = Promise.withResolvers();
    clients.listUserWebhooks.mockResolvedValueOnce({ webhooks: [backup] });
    clients.listUserWebhooks.mockReturnValue(reload.promise);
    clients.deleteUserWebhook.mockReturnValue(deletion.promise);

    render(<WebhookSection />);
    await screen.findByText("Backup");
    await createWebhook();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "common.delete: Backup" }));
    await confirmDelete();
    reload.resolve({ webhooks: [backup, deploy] });
    deletion.resolve({});

    expect(await screen.findByText("Deploy")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.queryByText("Backup")).not.toBeInTheDocument();
  });

  it("keeps a created webhook when the first list arrives after the reload", async () => {
    const firstList = Promise.withResolvers();
    clients.listUserWebhooks.mockReturnValueOnce(firstList.promise);
    clients.listUserWebhooks.mockResolvedValue({ webhooks: [backup, deploy] });

    render(<WebhookSection />);
    await createWebhook();
    await screen.findByText("Deploy");
    firstList.resolve({ webhooks: [backup] });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByText("Deploy")).toBeInTheDocument();
  });

  it("keeps the latest edit when an earlier reload arrives last", async () => {
    const firstReload = Promise.withResolvers();
    clients.listUserWebhooks.mockResolvedValue({ webhooks: [deploy] });
    clients.updateUserWebhook.mockImplementationOnce(async () => {
      clients.listUserWebhooks.mockReturnValueOnce(firstReload.promise);
      return {};
    });
    clients.updateUserWebhook.mockImplementationOnce(async () => {
      clients.listUserWebhooks.mockResolvedValueOnce({ webhooks: [{ ...deploy, displayName: "Renamed" }] });
      return {};
    });

    render(<WebhookSection />);
    await editWebhook();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await editWebhook();
    await screen.findByText("Renamed");
    firstReload.resolve({ webhooks: [deploy] });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByText("Renamed")).toBeInTheDocument();
  });

  it("still shows the first list when a later reload is refused", async () => {
    const firstList = Promise.withResolvers();
    clients.listUserWebhooks.mockReturnValueOnce(firstList.promise);
    clients.listUserWebhooks.mockRejectedValue(refusal());

    render(<WebhookSection />);
    await createWebhook();
    await waitFor(() => expect(showErrorToast).toHaveBeenCalled());
    firstList.resolve({ webhooks: [backup] });

    expect(await screen.findByText("Backup")).toBeInTheDocument();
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
