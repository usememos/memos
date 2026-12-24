import { clearAccessToken } from "@/auth-state";
import { clearReadingCopy } from "@/lib/offline/reading-copy";
import { ROUTES } from "@/router/routes";
import { buildAuthRoute, isPublicRoute } from "./redirect-safety";

// Re-export the pure helpers so existing call sites (`@/utils/auth-redirect`)
// keep working without every caller switching to the new module. The side-effectful
// `redirectOnAuthFailure` lives here; pure logic lives in `./redirect-safety`.
export {
  AUTH_AUTO_SIGN_IN_PARAM,
  AUTH_REASON_PARAM,
  AUTH_REASON_PROTECTED_MEMO,
  AUTH_REASON_SIGNUPS_CLOSED,
  AUTH_REDIRECT_PARAM,
  appendSearchParams,
  buildAuthRoute,
  getSafeRedirectPath,
  isPublicRoute,
  shouldGatePrivateInstance,
} from "./redirect-safety";

/** The longest the redirect waits for the reading copy to be cleared. */
const CLEAR_BEFORE_REDIRECT_MS = 2_000;

/**
 * Imperatively redirects the current document to the auth entry page, preserving
 * the current URL as the `redirect` target. Intended for hard-fail auth paths
 * (e.g. a refresh-token request returning 401 from a non-React context).
 *
 * No-ops when the user is already on an auth page or on a public page that
 * does not require authentication, unless `forceRedirect` is set.
 */
export function redirectOnAuthFailure(
  forceRedirect = false,
  options?: {
    redirect?: string | null;
    reason?: string | null;
  },
): void {
  const currentPath = window.location.pathname;
  const currentRedirectPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;

  // Already on auth page, nothing to do.
  if (currentPath.startsWith(ROUTES.AUTH)) {
    return;
  }

  // Don't redirect if it's a public route (unless forced, e.g. public visibility is disallowed).
  if (!forceRedirect && isPublicRoute(currentPath)) {
    return;
  }

  // The session ended. What the browser kept for it goes with it; the unsent memos stay
  // for this user's next sign-in.
  clearAccessToken();
  const target = buildAuthRoute({
    ...options,
    redirect: options?.redirect ?? currentRedirectPath,
  });
  // Leaving the page ends any database work still under way, so the copy is cleared before
  // the page is left. A database that never answers must not hold the user here.
  const cleared = clearReadingCopy().catch(() => undefined);
  const waitedEnough = new Promise<void>((resolve) => setTimeout(resolve, CLEAR_BEFORE_REDIRECT_MS));
  void Promise.race([cleared, waitedEnough]).then(() => window.location.replace(target));
}
