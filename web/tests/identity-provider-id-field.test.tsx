import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CreateIdentityProviderDialog from "@/components/CreateIdentityProviderDialog";

const clients = vi.hoisted(() => ({
  createIdentityProvider: vi.fn(),
}));

vi.mock("@/connect", () => ({
  identityProviderServiceClient: clients,
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string) => key,
}));

const providerIdField = () => screen.getByPlaceholderText<HTMLInputElement>("setting.sso.provider-id-placeholder");

/** Types into the emptied field one character at a time, each after what the field kept of the ones before. */
const typeProviderId = (text: string) => {
  const input = providerIdField();
  fireEvent.change(input, { target: { value: "" } });
  for (const character of text) {
    fireEvent.change(input, { target: { value: input.value + character } });
  }
};

describe("provider ID of a new identity provider", () => {
  beforeEach(() => {
    clients.createIdentityProvider.mockReset().mockResolvedValue({});
    render(<CreateIdentityProviderDialog open onOpenChange={vi.fn()} />);
  });

  it.each([
    ["okta-corp", "okta-corp"],
    ["Okta Corp", "okta-corp"],
    ["-okta--corp", "okta-corp"],
  ])("typing %j gives %s", (typed, expected) => {
    typeProviderId(typed);
    expect(providerIdField()).toHaveValue(expected);
  });

  it("creates the provider without a hyphen left at the end", async () => {
    typeProviderId("okta-");
    fireEvent.change(screen.getByPlaceholderText("setting.sso.client-id"), { target: { value: "client" } });
    fireEvent.change(screen.getByPlaceholderText("setting.sso.client-secret"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "common.create" }));

    await waitFor(() =>
      expect(clients.createIdentityProvider).toHaveBeenCalledWith(expect.objectContaining({ identityProviderId: "okta" })),
    );
  });
});
