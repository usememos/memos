import { create } from "@bufbuild/protobuf";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import CreateIdentityProviderDialog from "@/components/CreateIdentityProviderDialog";
import {
  FieldMappingSchema,
  IdentityProvider_Type,
  IdentityProviderConfigSchema,
  IdentityProviderSchema,
  OAuth2ConfigSchema,
} from "@/types/proto/api/idp_service_pb";

const clients = vi.hoisted(() => ({
  createIdentityProvider: vi.fn(),
  updateIdentityProvider: vi.fn(),
}));

vi.mock("@/connect", () => ({
  identityProviderServiceClient: clients,
}));

vi.mock("@/lib/toast", () => ({
  showErrorToast: vi.fn(),
  toast: { add: vi.fn() },
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string) => key,
}));

const renderDialog = (identityProvider?: Parameters<typeof CreateIdentityProviderDialog>[0]["identityProvider"]) =>
  render(<CreateIdentityProviderDialog open onOpenChange={vi.fn()} identityProvider={identityProvider} />);

describe("CreateIdentityProviderDialog", () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn(() => false);
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();
  });

  beforeEach(() => {
    clients.createIdentityProvider.mockReset();
    clients.updateIdentityProvider.mockReset();
  });

  it("submits a public OAuth2 client with an empty client secret and no scopes", async () => {
    clients.createIdentityProvider.mockResolvedValue({
      name: "identity-providers/github",
      title: "GitHub",
      type: IdentityProvider_Type.OAUTH2,
    });

    renderDialog();
    fireEvent.change(screen.getByPlaceholderText("setting.sso.client-id"), { target: { value: "public-client" } });
    fireEvent.change(screen.getByPlaceholderText("setting.sso.scopes"), { target: { value: "" } });

    const createButton = screen.getByRole("button", { name: "common.create" });
    expect(createButton).toBeEnabled();
    fireEvent.click(createButton);

    await waitFor(() => expect(clients.createIdentityProvider).toHaveBeenCalledTimes(1));
    const request = clients.createIdentityProvider.mock.calls[0][0];
    expect(request.identityProviderId).toBe("github");
    expect(request.identityProvider.config.config.case).toBe("oauth2Config");
    expect(request.identityProvider.config.config.value.clientSecret).toBe("");
    expect(request.identityProvider.config.config.value.scopes).toEqual([]);
  });

  it("updates an existing provider without resending its hidden client secret", async () => {
    const existing = create(IdentityProviderSchema, {
      name: "identity-providers/company",
      title: "Company",
      type: IdentityProvider_Type.OAUTH2,
      config: create(IdentityProviderConfigSchema, {
        config: {
          case: "oauth2Config",
          value: create(OAuth2ConfigSchema, {
            clientId: "company-client",
            authUrl: "https://idp.example.com/authorize",
            tokenUrl: "https://idp.example.com/token",
            userInfoUrl: "https://idp.example.com/userinfo",
            scopes: ["openid"],
            fieldMapping: create(FieldMappingSchema, { identifier: "sub" }),
          }),
        },
      }),
    });
    clients.updateIdentityProvider.mockResolvedValue(existing);

    renderDialog(existing);
    fireEvent.click(screen.getByRole("button", { name: "common.update" }));

    await waitFor(() => expect(clients.updateIdentityProvider).toHaveBeenCalledTimes(1));
    const request = clients.updateIdentityProvider.mock.calls[0][0];
    expect(request.identityProvider.config.config.value.clientSecret).toBe("");
    expect(request.identityProvider.config.config.value.scopes).toEqual(["openid"]);
  });
});
