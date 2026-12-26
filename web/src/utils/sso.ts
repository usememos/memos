import { absolutifyLink } from "@/lib/browser";
import { ROUTES } from "@/router/routes";
import { IdentityProvider, IdentityProvider_Type } from "@/types/proto/api/idp_service_pb";
import { getSafeRedirectPath } from "@/utils/auth-redirect";
import { storeOAuthState } from "@/utils/oauth";

export function getSSOConfig(identityProvider: IdentityProvider) {
  if (identityProvider.type !== IdentityProvider_Type.OAUTH2 || identityProvider.config?.config.case !== "oauth2Config") {
    return undefined;
  }
  const config = identityProvider.config.config.value;
  return config.authUrl && config.clientId ? config : undefined;
}

/** Prepares the same OAuth state and PKCE parameters for automatic and manual sign-in. */
export async function prepareSSOSignIn(identityProvider: IdentityProvider, redirectTarget?: string): Promise<string> {
  const config = getSSOConfig(identityProvider);
  if (!config) {
    throw new Error("Identity provider configuration is invalid.");
  }
  validateOAuthAuthorizeUrl(config.authUrl);
  const { state, codeChallenge } = await storeOAuthState(identityProvider.name, "signin", getSafeRedirectPath(redirectTarget));
  return buildOAuthAuthorizeUrl(config, {
    state,
    redirectUri: absolutifyLink(ROUTES.AUTH_CALLBACK),
    codeChallenge,
  });
}

/** Rejects an authorization endpoint the browser cannot navigate to, before OAuth state is stored. */
export function validateOAuthAuthorizeUrl(authUrl: string): void {
  parseOAuthAuthorizeUrl(authUrl);
}

function parseOAuthAuthorizeUrl(authUrl: string): URL {
  let url: URL;
  try {
    url = new URL(authUrl);
  } catch {
    throw new Error("Identity provider configuration is invalid.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Identity provider configuration is invalid.");
  }
  return url;
}

/** Builds the authorization redirect for sign-in and account-linking flows. */
export function buildOAuthAuthorizeUrl(
  config: { authUrl: string; clientId: string; scopes?: string[] },
  options: { state: string; redirectUri: string; codeChallenge?: string },
): string {
  const authUrl = parseOAuthAuthorizeUrl(config.authUrl);
  authUrl.searchParams.set("client_id", config.clientId);
  authUrl.searchParams.set("redirect_uri", options.redirectUri);
  authUrl.searchParams.set("state", options.state);
  authUrl.searchParams.set("response_type", "code");
  const scope = (config.scopes ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .join(" ");
  if (scope) {
    authUrl.searchParams.set("scope", scope);
  } else {
    authUrl.searchParams.delete("scope");
  }
  if (options.codeChallenge) {
    authUrl.searchParams.set("code_challenge", options.codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
  } else {
    authUrl.searchParams.delete("code_challenge");
    authUrl.searchParams.delete("code_challenge_method");
  }
  return authUrl.toString();
}

export async function signInWithSSO(identityProvider: IdentityProvider, redirectTarget?: string): Promise<void> {
  window.location.assign(await prepareSSOSignIn(identityProvider, redirectTarget));
}
