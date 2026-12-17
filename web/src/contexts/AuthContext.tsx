import { Code } from "@connectrpc/connect";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { clearAccessToken, getAccessToken } from "@/auth-state";
import { authServiceClient, refreshAccessToken, userServiceClient } from "@/connect";
import { userKeys } from "@/hooks/useUserQueries";
import { getDevicePreferences, subscribeDevicePreferences } from "@/lib/device-preferences";
import { hasConnectCode } from "@/lib/error";
import { isTransportFailure } from "@/lib/offline/reachability";
import { clearReadingCopy, loadSnapshot, saveSnapshot, setReadingCopyUser, updateSnapshotTags } from "@/lib/offline/reading-copy";
import { showErrorToast } from "@/lib/toast";
import type {
  User,
  UserSetting_EditorSetting,
  UserSetting_GeneralSetting,
  UserSetting_TagsSetting,
  UserSetting_WebhooksSetting,
} from "@/types/proto/api/user_service_pb";
import { translate } from "@/utils/i18n";

interface AuthState {
  currentUser: User | undefined;
  userGeneralSetting: UserSetting_GeneralSetting | undefined;
  userWebhooksSetting: UserSetting_WebhooksSetting | undefined;
  userTagsSetting: UserSetting_TagsSetting | undefined;
  /** Unset until the user first changes an editor preference. */
  userEditorSetting: UserSetting_EditorSetting | undefined;
  /** Authentication identity has settled, while user settings may still be loading. */
  isIdentityInitialized: boolean;
  /** User settings that affect memo presentation are safe to consume. */
  isUserSettingsInitialized: boolean;
  isInitialized: boolean;
  isLoading: boolean;
  /**
   * Startup got no answer from the server, so the identity is unknown: the session may be
   * perfectly good. Nothing is signed out and no token is cleared; initialize runs again
   * when the server answers.
   */
  isServerUnreachable: boolean;
  /**
   * The identity comes from the copy kept at the last successful start, because the server
   * did not answer. The app runs as that user; initialize runs again when the server
   * answers, and only then can the session turn out to have ended.
   */
  isFromSnapshot: boolean;
}

/** What is kept of the account for a start with no server. Webhook settings stay out: they hold addresses and secrets. */
interface AccountSnapshot {
  currentUser: User;
  userGeneralSetting: UserSetting_GeneralSetting | undefined;
  userTagsSetting: UserSetting_TagsSetting | undefined;
  userEditorSetting: UserSetting_EditorSetting | undefined;
}

interface AuthContextValue extends AuthState {
  initialize: () => Promise<void>;
  logout: () => Promise<void>;
  refetchSettings: () => Promise<void>;
  saveTagSettings: (write: () => Promise<UserSetting_TagsSetting>) => Promise<boolean>;
  setCurrentUser: (user: User | undefined) => void;
  /** Applies an editor setting locally, ahead of or instead of a refetch. */
  setUserEditorSetting: (setting: UserSetting_EditorSetting | undefined) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** Settled auth state for a request with no valid session (init finished, not loading). */
const UNAUTHENTICATED_STATE: AuthState = {
  currentUser: undefined,
  userGeneralSetting: undefined,
  userWebhooksSetting: undefined,
  userTagsSetting: undefined,
  userEditorSetting: undefined,
  isIdentityInitialized: true,
  isUserSettingsInitialized: true,
  isInitialized: true,
  isLoading: false,
  isServerUnreachable: false,
  isFromSnapshot: false,
};

/** The server answered that there is no session, or that it no longer accepts this one. */
const isRefusal = (error: unknown) => hasConnectCode(error, Code.Unauthenticated, Code.PermissionDenied);

/**
 * The server could not say whether the session is good: it gave no answer, or it answered
 * with trouble of its own, such as a 500 or a rate limit. The session is kept and startup is
 * tried again. Any other error is treated as before, as the end of the session, so that an
 * error that will not go away cannot hold the user on a retry screen.
 */
const isServerTrouble = (error: unknown) =>
  isTransportFailure(error) ||
  hasConnectCode(error, Code.Internal, Code.Unknown, Code.Unavailable, Code.DeadlineExceeded, Code.ResourceExhausted, Code.Aborted);

/** Nothing is known yet: startup has not finished. */
const PENDING_STATE: AuthState = {
  currentUser: undefined,
  userGeneralSetting: undefined,
  userWebhooksSetting: undefined,
  userTagsSetting: undefined,
  userEditorSetting: undefined,
  isIdentityInitialized: false,
  isUserSettingsInitialized: false,
  isInitialized: false,
  isLoading: true,
  isServerUnreachable: false,
  isFromSnapshot: false,
};

/** Startup stopped because the server did not answer. The identity stays unsettled. */
const UNREACHABLE_STATE: AuthState = { ...PENDING_STATE, isLoading: false, isServerUnreachable: true };

async function fetchUserSettings(userName: string) {
  const { userSettings: settings } = await userServiceClient.listUserSettings({ parent: userName });
  const generalSetting = settings.find((s) => s.value.case === "generalSetting");
  const webhooksSetting = settings.find((s) => s.value.case === "webhooksSetting");
  const tagsSetting = settings.find((s) => s.value.case === "tagsSetting");
  const editorSetting = settings.find((s) => s.value.case === "editorSetting");
  return {
    userGeneralSetting: generalSetting?.value.case === "generalSetting" ? generalSetting.value.value : undefined,
    userWebhooksSetting: webhooksSetting?.value.case === "webhooksSetting" ? webhooksSetting.value.value : undefined,
    userTagsSetting: tagsSetting?.value.case === "tagsSetting" ? tagsSetting.value.value : undefined,
    userEditorSetting: editorSetting?.value.case === "editorSetting" ? editorSetting.value.value : undefined,
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<AuthState>(PENDING_STATE);
  // Counts each start and each sign-out. A start that is still waiting on the server when
  // the user signs out, or when another start begins, must not publish what it then learns.
  const generationRef = useRef(0);
  const settingsRequest = useRef(0);
  // Set from the moment a sign-out starts until its cleanup here has finished. No start
  // begins in between: it could read the account just before the server ends the session.
  const signingOutRef = useRef(false);
  // The account as the server last gave it, for the reading copy. Turning "Offline reading"
  // on in the middle of a session keeps it from that moment, not from the next start.
  // It is forgotten wherever the session is found to be gone, so the switch cannot keep an
  // account whose session the server has ended.
  const accountRef = useRef<AccountSnapshot | undefined>(undefined);
  useEffect(() => {
    let kept = getDevicePreferences().keepOnDevice;
    const stop = subscribeDevicePreferences(() => {
      const keep = getDevicePreferences().keepOnDevice;
      const account = accountRef.current;
      if (keep && !kept && account) void saveSnapshot("account", account.currentUser.name, account);
      kept = keep;
    });
    return () => {
      stop();
    };
  }, []);

  const initialize = useCallback(async () => {
    // `initialize` also runs after sign-in, when the previous unauthenticated
    // state is already marked initialized. Reset the full-readiness flag so
    // consumers cannot render with the new identity and stale/default settings.
    if (signingOutRef.current) return;
    const generation = ++generationRef.current;
    const superseded = () => generation !== generationRef.current;
    // `isServerUnreachable` is left as it is: while a retry runs, the retry screen stays up.
    setState((prev) => ({
      ...prev,
      isUserSettingsInitialized: false,
      isInitialized: false,
      isLoading: true,
    }));

    // With no answer from the server, start as the user the app last started as, from the
    // copy kept then. Without a copy the identity stays unknown and the retry screen shows.
    // `verified` is the account the server has just confirmed, when it got that far: a copy
    // kept for anyone else is not this session's to show.
    const startWithoutServer = async (verified?: string) => {
      const snapshot = await loadSnapshot<AccountSnapshot>("account");
      if (superseded()) return;
      if (!snapshot || snapshot.user !== snapshot.value.currentUser.name || (verified !== undefined && snapshot.user !== verified)) {
        setState(UNREACHABLE_STATE);
        return;
      }
      accountRef.current = snapshot.value;
      const { currentUser, ...settings } = snapshot.value;
      setReadingCopyUser(currentUser.name);
      queryClient.setQueryData(userKeys.currentUser(), currentUser);
      queryClient.setQueryData(userKeys.detail(currentUser.name), currentUser);
      setState({
        currentUser,
        ...settings,
        userWebhooksSetting: undefined,
        isIdentityInitialized: true,
        isUserSettingsInitialized: true,
        isInitialized: true,
        isLoading: false,
        isServerUnreachable: false,
        isFromSnapshot: true,
      });
    };

    // Try to get or refresh the access token.
    // This handles PWA isolated storage scenarios (e.g., iOS Safari) where localStorage
    // may be empty but a valid HTTP-only refresh token cookie still exists.
    // getAccessToken() returns a cached token or loads from localStorage if valid.
    if (!getAccessToken()) {
      try {
        await refreshAccessToken();
      } catch (error) {
        // No answer, or a server error, is not a refusal: whether a session exists is still
        // unknown. Nothing is deleted, and the app starts from the kept copy or waits.
        if (isServerTrouble(error)) {
          await startWithoutServer();
          return;
        }
      }
      if (superseded()) return;
    }

    // If we still don't have a token after refresh attempt, skip getCurrentUser call
    // to avoid unnecessary network request for unauthenticated users.
    if (!getAccessToken()) {
      // No session, or one the server no longer accepts. What was kept for a user must not
      // outlive it; for a visitor who never signed in there is nothing to delete.
      setReadingCopyUser(undefined);
      void clearReadingCopy();
      accountRef.current = undefined;
      setState(UNAUTHENTICATED_STATE);
      return;
    }

    let verified: string | undefined;
    try {
      const { user: currentUser } = await authServiceClient.getCurrentUser({});
      if (superseded()) return;

      if (!currentUser) {
        clearAccessToken();
        accountRef.current = undefined;
        setState(UNAUTHENTICATED_STATE);
        return;
      }

      verified = currentUser.name;
      // Known before any view mounts, so each view finds its last data in the reading copy.
      setReadingCopyUser(currentUser.name);

      // Publish the verified identity immediately so route modules and their
      // data queries can start while display-sensitive settings are loading.
      setState((prev) => ({
        ...prev,
        currentUser,
        isIdentityInitialized: true,
      }));

      queryClient.setQueryData(userKeys.currentUser(), currentUser);
      queryClient.setQueryData(userKeys.detail(currentUser.name), currentUser);

      const settings = await fetchUserSettings(currentUser.name);
      if (superseded()) return;

      setState({
        currentUser,
        ...settings,
        isIdentityInitialized: true,
        isUserSettingsInitialized: true,
        isInitialized: true,
        isLoading: false,
        isServerUnreachable: false,
        isFromSnapshot: false,
      });
      const snapshot: AccountSnapshot = {
        currentUser,
        userGeneralSetting: settings.userGeneralSetting,
        userTagsSetting: settings.userTagsSetting,
        userEditorSetting: settings.userEditorSetting,
      };
      accountRef.current = snapshot;
      void saveSnapshot("account", currentUser.name, snapshot);
    } catch (error) {
      if (superseded()) return;
      console.error("Failed to initialize auth:", error);
      // Only a refusal ends the session. With no answer, or a server error, the token is
      // kept, so the app starts as this user once the server is well again.
      if (isServerTrouble(error)) {
        await startWithoutServer(verified);
        return;
      }
      // When the server refused the session, what was kept for it must not outlive it.
      if (isRefusal(error)) {
        setReadingCopyUser(undefined);
        void clearReadingCopy();
      }
      clearAccessToken();
      accountRef.current = undefined;
      setState(UNAUTHENTICATED_STATE);
    }
  }, [queryClient]);

  const logout = useCallback(async () => {
    signingOutRef.current = true;
    generationRef.current++;
    accountRef.current = undefined;
    try {
      await authServiceClient.signOut({});
    } catch (error) {
      console.error("[AuthContext] Failed to sign out:", error);
    } finally {
      // Once more, as the sign-out takes effect here: a start that began while the server
      // was being told must not publish the account after this.
      generationRef.current++;
      // Again: a start that was already under way may have filled it in since.
      accountRef.current = undefined;
      clearAccessToken();
      setState(UNAUTHENTICATED_STATE);
      queryClient.clear();
      // Signing out leaves nothing of the account in this browser.
      setReadingCopyUser(undefined);
      try {
        await clearReadingCopy();
      } finally {
        signingOutRef.current = false;
      }
    }
  }, [queryClient]);

  const keepTags = useCallback(async (user: string, userTagsSetting: UserSetting_TagsSetting | undefined) => {
    const account = accountRef.current;
    if (account?.currentUser.name !== user) return;
    accountRef.current = { ...account, userTagsSetting };
    if (!(await updateSnapshotTags(user, userTagsSetting))) showErrorToast(translate("offline.not-available"));
  }, []);

  const refetchSettings = useCallback(async () => {
    const user = state.currentUser?.name;
    if (!user) return;
    const generation = generationRef.current;
    const request = ++settingsRequest.current;
    const account = accountRef.current;
    const settings = await fetchUserSettings(user);
    if (generation !== generationRef.current || request !== settingsRequest.current) return;
    // A tag save can finish while a theme or locale refresh is in flight. Keep both changes.
    const tagsChanged = account !== accountRef.current;
    setState((prev) =>
      prev.currentUser?.name === user
        ? { ...prev, ...settings, userTagsSetting: tagsChanged ? prev.userTagsSetting : settings.userTagsSetting }
        : prev,
    );
    if (!tagsChanged) await keepTags(user, settings.userTagsSetting);
  }, [keepTags, state.currentUser?.name]);

  const saveTagSettings = useCallback(
    async (write: () => Promise<UserSetting_TagsSetting>) => {
      const user = state.currentUser?.name;
      if (!user || signingOutRef.current || accountRef.current?.currentUser.name !== user) return false;
      const generation = generationRef.current;
      const userTagsSetting = await write();
      if (generation !== generationRef.current) return false;
      setState((prev) => (prev.currentUser?.name === user ? { ...prev, userTagsSetting } : prev));
      await keepTags(user, userTagsSetting);
      return true;
    },
    [keepTags, state.currentUser?.name],
  );

  // Sync the updated user to AuthContext and React Query cache after profile changes
  const setCurrentUser = useCallback(
    (user: User | undefined) => {
      const previousUser = queryClient.getQueryData<User>(userKeys.currentUser());
      setState((prev) => ({ ...prev, currentUser: user }));
      if (user) {
        queryClient.setQueryData(userKeys.currentUser(), user);
        queryClient.setQueryData(userKeys.detail(user.name), user);
      } else {
        queryClient.removeQueries({ queryKey: userKeys.currentUser(), exact: true });
        if (previousUser?.name) {
          queryClient.removeQueries({ queryKey: userKeys.detail(previousUser.name), exact: true });
        }
      }
    },
    [queryClient],
  );

  const setUserEditorSetting = useCallback((setting: UserSetting_EditorSetting | undefined) => {
    setState((prev) => ({ ...prev, userEditorSetting: setting }));
  }, []);

  // Memoize context value to prevent unnecessary re-renders of consumers
  const value = useMemo(
    () => ({
      ...state,
      initialize,
      logout,
      refetchSettings,
      saveTagSettings,
      setCurrentUser,
      setUserEditorSetting,
    }),
    [state, initialize, logout, refetchSettings, saveTagSettings, setCurrentUser, setUserEditorSetting],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return context;
}

// Convenience hook for just the current user
export function useCurrentUserFromAuth() {
  const { currentUser } = useAuth();
  return currentUser;
}
