import { Code, ConnectError } from "@connectrpc/connect";
import { render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AuthCallback from "@/pages/AuthCallback";
import { storeOAuthState } from "@/utils/oauth";

const mocks = vi.hoisted(() => ({ initialize: vi.fn(), signIn: vi.fn(), createLinkedIdentity: vi.fn(), navigateTo: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ initialize: mocks.initialize, isInitialized: true }) }));
vi.mock("@/connect", () => ({
  authServiceClient: { signIn: mocks.signIn },
  userServiceClient: { createLinkedIdentity: mocks.createLinkedIdentity },
}));
vi.mock("@/auth-state", () => ({ clearAccessToken: vi.fn(), setAccessToken: vi.fn() }));
vi.mock("@/hooks/useNavigateTo", () => ({ default: () => mocks.navigateTo }));
vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key, translate: (key: string) => key }));
vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ generalSetting: {} }) }));
vi.mock("@/components/AuthFooter", () => ({ default: () => null }));

const renderCallback = (search: string) =>
  render(
    <StrictMode>
      <MemoryRouter initialEntries={[`/auth/callback?${search}`]}>
        <AuthCallback />
      </MemoryRouter>
    </StrictMode>,
  );
const expectRecovery = async (redirect?: string) => {
  const link = await screen.findByRole("link", { name: "auth.back-to-sign-in" });
  const url = new URL(link.getAttribute("href")!, "http://localhost");
  expect(url.pathname).toBe("/auth");
  expect(url.searchParams.get("auto_sign_in")).toBe("false");
  expect(url.searchParams.get("redirect")).toBe(redirect ?? null);
};

describe("SSO callback recovery", () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("offers manual recovery after cancellation while retaining the validated destination", async () => {
    const { state } = await storeOAuthState("identityProviders/company", "signin", "/memos/example#comment");
    renderCallback(`error=access_denied&state=${state}`);
    await expectRecovery("/memos/example#comment");
    expect(screen.getByRole("alert")).toHaveTextContent("access_denied");
    expect(mocks.signIn).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("oauth_state")).toBeNull();
  });

  it("does not trust the return path when cancellation state does not match", async () => {
    await storeOAuthState("identityProviders/company", "signin", "/memos/example");
    renderCallback("error=access_denied&state=wrong");
    await expectRecovery();
    expect(mocks.signIn).not.toHaveBeenCalled();
  });

  it("offers manual recovery when authorization code or state is missing", async () => {
    renderCallback("code=example");
    await expectRecovery();
    expect(mocks.signIn).not.toHaveBeenCalled();
  });

  it("retains the destination after the sign-in RPC fails without retrying", async () => {
    const { state } = await storeOAuthState("identityProviders/company", "signin", "/memos/example");
    mocks.signIn.mockRejectedValueOnce(new Error("Provider unavailable"));
    renderCallback(`code=example&state=${state}`);
    await expectRecovery("/memos/example");
    expect(mocks.signIn).toHaveBeenCalledOnce();
    expect(screen.getByRole("alert")).toHaveTextContent("Provider unavailable");
  });

  it("completes a successful callback once and returns to the requested destination", async () => {
    const { state } = await storeOAuthState("identityProviders/company", "signin", "/memos/example");
    mocks.signIn.mockResolvedValueOnce({});
    renderCallback(`code=example&state=${state}`);
    await waitFor(() => expect(mocks.navigateTo).toHaveBeenCalledWith("/memos/example"));
    expect(mocks.signIn).toHaveBeenCalledOnce();
    expect(mocks.signIn).toHaveBeenCalledWith({
      credentials: {
        case: "ssoCredentials",
        value: {
          identityProvider: "identityProviders/company",
          code: "example",
          redirectUri: `${window.location.origin}/auth/callback`,
          codeVerifier: expect.any(String),
        },
      },
    });
  });

  it("explains a missing code or state in the viewer's language", async () => {
    renderCallback("code=example");
    await expectRecovery();
    expect(screen.getByRole("alert")).toHaveTextContent("auth.callback-incomplete");
  });

  it("explains a state that does not match as an expired or used link, not an attack", async () => {
    await storeOAuthState("identityProviders/company", "signin", "/memos/example");
    renderCallback("code=example&state=wrong");
    await expectRecovery();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("auth.callback-expired");
    expect(alert).not.toHaveTextContent("CSRF");
    expect(mocks.signIn).not.toHaveBeenCalled();
  });

  it("shows the provider's error without English labels around it", async () => {
    const { state } = await storeOAuthState("identityProviders/company", "signin");
    const description = encodeURIComponent("The user denied access");
    renderCallback(`error=access_denied&error_description=${description}&error_uri=https%3A%2F%2Fexample.com%2Fhelp&state=${state}`);
    await expectRecovery();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("The user denied access\naccess_denied\nhttps://example.com/help");
  });

  it("shows a provider description that contains a percent sign", async () => {
    const { state } = await storeOAuthState("identityProviders/company", "signin");
    renderCallback(`error=access_denied&error_description=${encodeURIComponent("Only 100% of seats are taken")}&state=${state}`);
    await expectRecovery();
    expect(screen.getByRole("alert")).toHaveTextContent("Only 100% of seats are taken");
  });

  it("shows a server error without its status code", async () => {
    const { state } = await storeOAuthState("identityProviders/company", "signin");
    mocks.signIn.mockRejectedValueOnce(new ConnectError("identity provider not found", Code.InvalidArgument));
    renderCallback(`code=example&state=${state}`);
    await expectRecovery();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("identity provider not found");
    expect(alert).not.toHaveTextContent("invalid_argument");
  });

  it("explains a link that cannot finish because nobody is signed in", async () => {
    const { state } = await storeOAuthState("identityProviders/company", "link", "/setting", "users/alice");
    renderCallback(`code=example&state=${state}`);
    await expectRecovery("/setting");
    expect(screen.getByRole("alert")).toHaveTextContent("error.link-identity-failed");
    expect(mocks.createLinkedIdentity).not.toHaveBeenCalled();
  });
});
