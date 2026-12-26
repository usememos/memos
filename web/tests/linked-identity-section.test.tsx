import { create } from "@bufbuild/protobuf";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import LinkedIdentitySection from "@/components/Settings/LinkedIdentitySection";
import { IdentityProvider_Type, IdentityProviderSchema } from "@/types/proto/api/idp_service_pb";
import { storeOAuthState } from "@/utils/oauth";

const mocks = vi.hoisted(() => ({
  listIdentityProviders: vi.fn(),
  listLinkedIdentities: vi.fn(),
  handleError: vi.fn(),
}));

vi.mock("@/connect", () => ({
  identityProviderServiceClient: { listIdentityProviders: mocks.listIdentityProviders },
  userServiceClient: { listLinkedIdentities: mocks.listLinkedIdentities },
}));

vi.mock("@/hooks/useCurrentUser", () => ({
  default: () => ({ name: "users/alice" }),
}));

vi.mock("@/hooks/useConfigurationQueries", () => ({
  useConfigurationStatus: () => undefined,
  findManagedResource: () => undefined,
}));

vi.mock("@/lib/error", () => ({
  handleError: mocks.handleError,
}));

vi.mock("@/lib/toast", () => ({
  showErrorToast: vi.fn(),
  toast: { add: vi.fn() },
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string) => key,
}));

describe("LinkedIdentitySection", () => {
  beforeEach(() => {
    sessionStorage.clear();
    mocks.listIdentityProviders.mockReset();
    mocks.listLinkedIdentities.mockReset();
    mocks.handleError.mockReset();
  });

  it("rejects an invalid authorization endpoint without overwriting existing OAuth state", async () => {
    const invalidProvider = create(IdentityProviderSchema, {
      name: "identity-providers/invalid",
      title: "Invalid SSO",
      type: IdentityProvider_Type.OAUTH2,
      config: {
        config: {
          case: "oauth2Config",
          value: {
            authUrl: "javascript:alert(1)",
            clientId: "client",
            scopes: [],
          },
        },
      },
    });
    mocks.listIdentityProviders.mockResolvedValue({ identityProviders: [invalidProvider] });
    mocks.listLinkedIdentities.mockResolvedValue({ linkedIdentities: [] });

    const { state: existingState } = await storeOAuthState("identity-providers/existing", "signin", "/memos/existing");
    const storedBefore = sessionStorage.getItem("oauth_state");
    expect(storedBefore).toContain(existingState);

    render(<LinkedIdentitySection />);
    fireEvent.click(await screen.findByRole("button", { name: "common.link" }));

    await waitFor(() => expect(mocks.handleError).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem("oauth_state")).toBe(storedBefore);
  });
});
