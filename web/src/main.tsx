import "@github/relative-time-element";
import { QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import React, { useCallback, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";
import "./i18n";
import "./index.css";
import { Toast, Tooltip } from "@usememos/ui";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import ServerUnreachable from "@/components/ServerUnreachable";
import { refreshAccessToken } from "@/connect";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { InstanceProvider, useInstance } from "@/contexts/InstanceContext";
import { useImageRetryOnReconnect } from "@/hooks/useImageRetryOnReconnect";
import { useLiveMemoRefresh } from "@/hooks/useLiveMemoRefresh";
import { useOutboxRuntime } from "@/hooks/useOutbox";
import { useTokenRefreshOnFocus } from "@/hooks/useTokenRefreshOnFocus";
import { getReachability, onReachable, startReachabilityMonitor } from "@/lib/offline/reachability";
import { syncImageCache, trimViews } from "@/lib/offline/reading-copy";
import { registerServiceWorker } from "@/lib/offline/register-sw";
import { queryClient } from "@/lib/query-client";
import { toast } from "@/lib/toast";
import router from "./router";
import { applyLocaleEarly, useTranslate } from "./utils/i18n";
import { applyThemeEarly } from "./utils/theme";

// Apply theme and locale early to prevent flash
applyThemeEarly();
applyLocaleEarly();

// Watch for the moments a lost connection tends to come back.
startReachabilityMonitor();

// Keep the app itself in the browser, so it starts with no network.
registerServiceWorker();

// Inner component that initializes contexts
function AppInitializer({ children }: { children: React.ReactNode }) {
  const { isIdentityInitialized, isServerUnreachable, isFromSnapshot, initialize: initAuth, currentUser } = useAuth();
  const { isProfileInitialized, initialize: initInstance, refreshProfile } = useInstance();
  const initStartedRef = useRef(false);
  const profileIdentity = useRef<string | undefined>(undefined);

  // Instance and identity start in parallel for better performance.
  const init = useCallback(async () => {
    await Promise.all([initInstance(), initAuth()]);
  }, [initAuth, initInstance]);

  // Initialize on mount.
  useEffect(() => {
    if (initStartedRef.current) return;
    initStartedRef.current = true;
    void init();
  }, [init]);

  // Startup got no answer: the retry screen is up, or the app runs from the copy kept at
  // the last start. Either way, start again as soon as the server does answer, with no reload.
  useEffect(() => {
    if (!isServerUnreachable && !isFromSnapshot) return;
    const stop = onReachable(() => void init());
    // The server may have answered between the failed start and this subscription, which
    // only hears of changes from now on.
    if (getReachability() === "online") void init();
    return stop;
  }, [isServerUnreachable, isFromSnapshot, init]);

  // The image cache exists only for a signed-in user with the reading copy on; the service
  // worker fills it while it exists. Old views are dropped once per start. Nothing is decided
  // before the identity is known: while it is still loading, "no user" is not "signed out".
  const signedIn = Boolean(currentUser);
  useEffect(() => {
    if (!isIdentityInitialized) return;
    void syncImageCache(signedIn);
    if (signedIn) void trimViews();
  }, [signedIn, isIdentityInitialized]);

  // The profile names what a signed-in user may see (the admin, the AI features that are ready),
  // so signing in or out without a page load fetches it again.
  const identity = currentUser?.name ?? "";
  useEffect(() => {
    if (!isIdentityInitialized || !isProfileInitialized) return;
    if (profileIdentity.current !== undefined && profileIdentity.current !== identity) void refreshProfile();
    profileIdentity.current = identity;
  }, [identity, isIdentityInitialized, isProfileInitialized, refreshProfile]);

  // Proactively refresh token on window focus to prevent 401 errors
  // Only enabled when user is authenticated
  // Related: https://github.com/usememos/memos/issues/5589
  useTokenRefreshOnFocus(refreshAccessToken, !!currentUser);

  // Live refresh: listen for memo changes via SSE and invalidate caches.
  useLiveMemoRefresh();

  // The outbox: memos written here that the server does not have yet are sent when it answers.
  useOutboxRuntime(currentUser?.name);

  // Pictures that failed to load while the server was away load again once it is back.
  useImageRetryOnReconnect();

  if (isServerUnreachable) {
    return <ServerUnreachable onRetry={init} />;
  }

  // Route loading and feed requests only need the verified identity and the
  // instance profile. Display-sensitive settings continue in the background;
  // PagedMemoList keeps memo content hidden until privacy settings have settled.
  if (!isIdentityInitialized || !isProfileInitialized) {
    return null;
  }

  return <>{children}</>;
}

/** The one place toasts render, with their close buttons named in the user's language. */
function ToastViewport() {
  const t = useTranslate();
  return <Toast.Viewport closeLabel={t("common.close")} />;
}

function Main() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <InstanceProvider>
          <AuthProvider>
            <Tooltip.Provider>
              <AppInitializer>
                <Toast.Provider toastManager={toast}>
                  <RouterProvider router={router} />
                  <ToastViewport />
                </Toast.Provider>
              </AppInitializer>
            </Tooltip.Provider>
          </AuthProvider>
        </InstanceProvider>
        <ReactQueryDevtools initialIsOpen={false} />
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

const container = document.getElementById("root");
const root = createRoot(container as HTMLElement);
root.render(<Main />);
