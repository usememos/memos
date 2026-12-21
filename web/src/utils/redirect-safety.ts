import { ROUTES } from "@/router/routes";

/** Query parameter used to preserve the intended destination across the auth flow. */
export const AUTH_REDIRECT_PARAM = "redirect";

/** Set to false to show manual SSO controls instead of automatically redirecting. */
export const AUTH_AUTO_SIGN_IN_PARAM = "auto_sign_in";

/** Query parameter used to surface why the user was sent to the auth page. */
export const AUTH_REASON_PARAM = "reason";

/** Reason code signalling that the user hit a memo that requires authentication. */
export const AUTH_REASON_PROTECTED_MEMO = "protected-memo";

/** Reason code for a visitor sent from the sign-up page while registration is closed. */
export const AUTH_REASON_SIGNUPS_CLOSED = "signups-closed";

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Validates a post-authentication redirect target.
 *
 * Returns the path when it is a safe same-origin internal destination, otherwise `undefined`.
 * Rejected targets include: non-string / empty, protocol-relative URLs (`//host`), backslash-prefixed
 * targets (`/\host`), strings containing ASCII control characters, absolute URLs,
 * and any auth-family route (`/auth`, `/auth/callback`, …) which must not be a landing target
 * after sign-in.
 */
export function getSafeRedirectPath(path: string | null | undefined): string | undefined {
  if (!path) {
    return undefined;
  }

  // Browsers normalize backslashes to `/` and strip ASCII tab/newline characters,
  // so `/\evil.example` and `/\t/evil.example` can resolve to another origin.
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\") || hasControlChar(path)) {
    return undefined;
  }

  // Never let a redirect target point back into the auth flow — it would either
  // bounce the user in a guest/auth guard loop or hijack the OAuth callback.
  if (
    path === ROUTES.AUTH ||
    path.startsWith(`${ROUTES.AUTH}/`) ||
    path.startsWith(`${ROUTES.AUTH}?`) ||
    path.startsWith(`${ROUTES.AUTH}#`)
  ) {
    return undefined;
  }

  return path;
}

/**
 * Builds a URL pointing at the auth entry page, optionally embedding a validated
 * `redirect` target and a machine-readable `reason` code.
 */
export function buildAuthRoute(options?: { redirect?: string | null; reason?: string | null; autoSignIn?: boolean }): string {
  const searchParams = new URLSearchParams();
  const redirectPath = getSafeRedirectPath(options?.redirect);

  if (redirectPath) {
    searchParams.set(AUTH_REDIRECT_PARAM, redirectPath);
  }

  if (options?.reason) {
    searchParams.set(AUTH_REASON_PARAM, options.reason);
  }

  if (options?.autoSignIn === false) {
    searchParams.set(AUTH_AUTO_SIGN_IN_PARAM, "false");
  }

  const search = searchParams.toString();
  return search ? `${ROUTES.AUTH}?${search}` : ROUTES.AUTH;
}

const PUBLIC_ROUTE_PREFIXES = [
  ROUTES.AUTH, // Authentication pages
  ROUTES.ABOUT, // About page
  ROUTES.EXPLORE, // Explore page
  `${ROUTES.SHARED_MEMO}/`, // Shared memo pages (share-link viewer)
  "/u/", // Legacy author links redirect to Home with a creator filter
  "/memos/", // Individual memo detail pages (dynamic)
] as const;

/**
 * Reports whether a given pathname corresponds to a page that unauthenticated
 * visitors are allowed to view without being bounced to the auth page.
 */
export function isPublicRoute(path: string): boolean {
  return PUBLIC_ROUTE_PREFIXES.some((route) => path.startsWith(route));
}

/**
 * Reports whether an anonymous visitor to a private instance should be redirected
 * to the sign-in page for the given path.
 *
 * A private instance (no configured instance URL) hides everything from anonymous
 * visitors except share-link pages, which stay accessible so public shares keep
 * working. Authenticated visitors and open instances are never gated.
 */
export function shouldGatePrivateInstance(params: { isPrivateInstance: boolean; isAuthenticated: boolean; pathname: string }): boolean {
  const { isPrivateInstance, isAuthenticated, pathname } = params;
  if (!isPrivateInstance || isAuthenticated) {
    return false;
  }
  return !pathname.startsWith(`${ROUTES.SHARED_MEMO}/`);
}

/**
 * Appends the given search params to a path, so links between auth pages
 * (sign-in <-> sign-up) preserve the redirect target and other params.
 */
export function appendSearchParams(path: string, searchParams: URLSearchParams): string {
  const queryString = searchParams.toString();
  return queryString ? `${path}?${queryString}` : path;
}
