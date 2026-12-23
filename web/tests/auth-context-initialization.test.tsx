import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UserSetting_TagsSettingSchema } from "@/types/proto/api/user_service_pb";

const authState = vi.hoisted(() => ({ hasToken: false }));
const clients = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  listUserSettings: vi.fn(),
  getUserSetting: vi.fn(),
  updateUserSetting: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("@/auth-state", () => ({
  clearAccessToken: vi.fn(),
  getAccessToken: () => (authState.hasToken ? "token" : undefined),
}));

const readingCopy = vi.hoisted(() => ({
  loadSnapshot: vi.fn(),
  saveSnapshot: vi.fn(),
  updateSnapshotTags: vi.fn(),
  clearReadingCopy: vi.fn(),
  setReadingCopyUser: vi.fn(),
}));

vi.mock("@/lib/offline/reading-copy", () => readingCopy);

vi.mock("@/connect", () => ({
  authServiceClient: {
    getCurrentUser: clients.getCurrentUser,
    signOut: clients.signOut,
  },
  refreshAccessToken: vi.fn(async () => undefined),
  userServiceClient: {
    listUserSettings: clients.listUserSettings,
    getUserSetting: clients.getUserSetting,
    updateUserSetting: clients.updateUserSetting,
  },
}));

import { Code, ConnectError } from "@connectrpc/connect";
import { clearAccessToken } from "@/auth-state";
import { refreshAccessToken } from "@/connect";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { useTagSettings } from "@/hooks/useTagSettings";
import { TransportError } from "@/lib/offline/reachability";

const Probe = () => {
  const {
    currentUser,
    initialize,
    refetchSettings,
    isFromSnapshot,
    isInitialized,
    isServerUnreachable,
    isUserSettingsInitialized,
    logout,
    userGeneralSetting,
  } = useAuth();
  return (
    <div>
      <span data-testid="initialized">{isInitialized ? "yes" : "no"}</span>
      <span data-testid="unreachable">{isServerUnreachable ? "yes" : "no"}</span>
      <span data-testid="from-snapshot">{isFromSnapshot ? "yes" : "no"}</span>
      <span data-testid="user-settings-initialized">{isUserSettingsInitialized ? "yes" : "no"}</span>
      <span data-testid="user">{currentUser?.name ?? "none"}</span>
      <span data-testid="locale">{userGeneralSetting?.locale ?? "none"}</span>
      <button type="button" onClick={() => void initialize()}>
        initialize
      </button>
      <button type="button" onClick={() => void refetchSettings()}>
        refresh settings
      </button>
      <button type="button" onClick={() => void logout()}>
        sign out
      </button>
    </div>
  );
};

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <AuthProvider>{children}</AuthProvider>
  </QueryClientProvider>
);

describe("AuthProvider initialization", () => {
  beforeEach(() => {
    authState.hasToken = false;
    clients.getCurrentUser.mockReset();
    clients.listUserSettings.mockReset();
    clients.getUserSetting.mockReset();
    clients.updateUserSetting.mockReset();
    clients.signOut.mockReset();
    readingCopy.loadSnapshot.mockReset().mockResolvedValue(undefined);
    readingCopy.updateSnapshotTags.mockReset().mockResolvedValue(true);
    readingCopy.saveSnapshot.mockReset().mockResolvedValue(undefined);
    readingCopy.clearReadingCopy.mockReset().mockResolvedValue(undefined);
    readingCopy.setReadingCopyUser.mockReset();
  });

  it("resets full readiness while post-sign-in settings are pending", async () => {
    let resolveSettings!: (value: { userSettings: [] }) => void;
    clients.getCurrentUser.mockResolvedValue({ user: { name: "users/alice", username: "alice" } });
    clients.listUserSettings.mockImplementation(() => new Promise<{ userSettings: [] }>((resolve) => (resolveSettings = resolve)));

    render(<Probe />, { wrapper });

    // Settle the initial unauthenticated pass; this reproduces the state from
    // which PasswordSignInForm and AuthCallback invoke initialize again.
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));
    await waitFor(() => expect(screen.getByTestId("initialized")).toHaveTextContent("yes"));

    authState.hasToken = true;
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));
    await waitFor(() => expect(screen.getByTestId("user")).toHaveTextContent("users/alice"));
    expect(screen.getByTestId("initialized")).toHaveTextContent("no");
    expect(screen.getByTestId("user-settings-initialized")).toHaveTextContent("no");

    resolveSettings({ userSettings: [] });
    await waitFor(() => expect(screen.getByTestId("user-settings-initialized")).toHaveTextContent("yes"));
    expect(screen.getByTestId("initialized")).toHaveTextContent("yes");
  });

  it("keeps the session when startup gets no answer from the server", async () => {
    authState.hasToken = true;
    // What a failed fetch looks like once Connect has wrapped it.
    const noAnswer = new ConnectError(
      "Failed to fetch",
      Code.Unknown,
      undefined,
      undefined,
      new TransportError(new TypeError("Failed to fetch")),
    );
    clients.getCurrentUser.mockRejectedValue(noAnswer);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));

    await waitFor(() => expect(screen.getByTestId("unreachable")).toHaveTextContent("yes"));
    expect(clearAccessToken).not.toHaveBeenCalled();
    // The identity is unsettled, not "signed out": nothing may route to sign-in on it.
    expect(screen.getByTestId("initialized")).toHaveTextContent("no");
    expect(screen.getByTestId("user")).toHaveTextContent("none");
  });

  it("starts as the user once the server answers again", async () => {
    authState.hasToken = true;
    clients.getCurrentUser.mockRejectedValueOnce(new TransportError(new TypeError("Failed to fetch")));
    clients.getCurrentUser.mockResolvedValue({ user: { name: "users/alice", username: "alice" } });
    clients.listUserSettings.mockResolvedValue({ userSettings: [] });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));
    await waitFor(() => expect(screen.getByTestId("unreachable")).toHaveTextContent("yes"));

    fireEvent.click(screen.getByRole("button", { name: "initialize" }));

    await waitFor(() => expect(screen.getByTestId("user")).toHaveTextContent("users/alice"));
    expect(screen.getByTestId("unreachable")).toHaveTextContent("no");
    expect(clearAccessToken).not.toHaveBeenCalled();
  });

  it("starts as the user from the kept copy when the server gives no answer", async () => {
    authState.hasToken = true;
    clients.getCurrentUser.mockRejectedValue(new TransportError(new TypeError("Failed to fetch")));
    readingCopy.loadSnapshot.mockResolvedValue({
      user: "users/alice",
      value: { currentUser: { name: "users/alice", username: "alice" }, userGeneralSetting: undefined },
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));

    await waitFor(() => expect(screen.getByTestId("user")).toHaveTextContent("users/alice"));
    expect(screen.getByTestId("from-snapshot")).toHaveTextContent("yes");
    expect(screen.getByTestId("initialized")).toHaveTextContent("yes");
    expect(screen.getByTestId("unreachable")).toHaveTextContent("no");
    expect(clearAccessToken).not.toHaveBeenCalled();
    // Known before any view mounts, so views find their last data.
    expect(readingCopy.setReadingCopyUser).toHaveBeenCalledWith("users/alice");
  });

  it("keeps a copy of the account after a successful start, without the webhook settings", async () => {
    authState.hasToken = true;
    clients.getCurrentUser.mockResolvedValue({ user: { name: "users/alice", username: "alice" } });
    clients.listUserSettings.mockResolvedValue({
      userSettings: [
        { value: { case: "generalSetting", value: { locale: "en" } } },
        { value: { case: "webhooksSetting", value: { webhooks: [{ url: "https://example.com/hook" }] } } },
      ],
    });

    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));

    await waitFor(() => expect(readingCopy.saveSnapshot).toHaveBeenCalled());
    const [kind, user, value] = readingCopy.saveSnapshot.mock.calls[0];
    expect(kind).toBe("account");
    expect(user).toBe("users/alice");
    expect(value.userGeneralSetting).toEqual({ locale: "en" });
    expect(JSON.stringify(value)).not.toContain("example.com/hook");
    expect(screen.getByTestId("from-snapshot")).toHaveTextContent("no");
  });

  it("keeps changed blur rules for the next offline start", async () => {
    authState.hasToken = true;
    clients.getCurrentUser.mockResolvedValue({ user: { name: "users/alice", username: "alice" } });
    clients.listUserSettings.mockResolvedValue({ userSettings: [] });
    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));
    await waitFor(() => expect(readingCopy.saveSnapshot).toHaveBeenCalledOnce());
    const userTagsSetting = { tags: { work: { blurContent: true } } };
    clients.listUserSettings.mockResolvedValue({ userSettings: [{ value: { case: "tagsSetting", value: userTagsSetting } }] });
    fireEvent.click(screen.getByRole("button", { name: "refresh settings" }));
    await waitFor(() => expect(readingCopy.updateSnapshotTags).toHaveBeenLastCalledWith("users/alice", userTagsSetting));
  });

  it("rejects an older settings response after a newer refresh completes", async () => {
    authState.hasToken = true;
    clients.getCurrentUser.mockResolvedValue({ user: { name: "users/alice" } });
    const old = Promise.withResolvers<{ userSettings: [] }>();
    const tags = create(UserSetting_TagsSettingSchema, { tags: { journal: { blurContent: true } } });
    clients.listUserSettings
      .mockResolvedValueOnce({ userSettings: [] })
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ userSettings: [{ value: { case: "tagsSetting", value: tags } }] });
    const { result } = renderHook(useAuth, { wrapper });
    await act(() => result.current.initialize());
    const first = result.current.refetchSettings();
    await act(() => result.current.refetchSettings());
    await act(async () => {
      old.resolve({ userSettings: [] });
      await first;
    });
    expect(result.current.userTagsSetting).toBe(tags);
    expect(readingCopy.updateSnapshotTags).toHaveBeenCalledExactlyOnceWith("users/alice", tags);
  });

  it("serializes two tag edits against the server map and uses each write response without another list request", async () => {
    authState.hasToken = true;
    clients.getCurrentUser.mockResolvedValue({ user: { name: "users/alice" } });
    clients.listUserSettings.mockResolvedValueOnce({ userSettings: [] }).mockRejectedValue(new Error("read failed"));
    let saved = {
      value: { case: "tagsSetting", value: create(UserSetting_TagsSettingSchema, { tags: { remote: { blurContent: true } } }) },
    };
    clients.getUserSetting.mockImplementation(async () => saved);
    clients.updateUserSetting.mockImplementation(async ({ userSetting }) => {
      saved = userSetting;
      return saved;
    });
    const { result } = renderHook(() => ({ auth: useAuth(), sidebar: useTagSettings(), settings: useTagSettings() }), { wrapper });
    await act(() => result.current.auth.initialize());
    await act(async () => {
      const first = result.current.sidebar.save("journal", { blurContent: true });
      const second = result.current.settings.save("work", { blurContent: true });
      expect(await Promise.all([first, second])).toEqual([true, true]);
    });
    expect(Object.keys(result.current.auth.userTagsSetting!.tags).sort()).toEqual(["journal", "remote", "work"]);
    expect(clients.listUserSettings).toHaveBeenCalledOnce();
    expect(readingCopy.updateSnapshotTags).toHaveBeenLastCalledWith("users/alice", saved.value.value);
  });

  it("applies the saved tags after offline startup and ignores a late settings read", async () => {
    authState.hasToken = true;
    clients.getCurrentUser.mockRejectedValue(new TransportError(new TypeError("offline")));
    readingCopy.loadSnapshot.mockResolvedValue({ user: "users/alice", value: { currentUser: { name: "users/alice" } } });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { result } = renderHook(useAuth, { wrapper });
    await act(() => result.current.initialize());
    const old = Promise.withResolvers<{ userSettings: [] }>();
    clients.listUserSettings.mockReturnValueOnce(old.promise);
    const read = result.current.refetchSettings();
    const tags = create(UserSetting_TagsSettingSchema, { tags: { journal: { blurContent: true } } });
    await act(async () => {
      expect(await result.current.saveTagSettings(async () => tags)).toBe(true);
      old.resolve({ userSettings: [] });
      await read;
    });
    expect(result.current.userTagsSetting).toBe(tags);
    expect(readingCopy.updateSnapshotTags).toHaveBeenCalledExactlyOnceWith("users/alice", tags);
  });

  it("signs out when the server refuses the session", async () => {
    authState.hasToken = true;
    clients.getCurrentUser.mockRejectedValue(new ConnectError("session revoked", Code.Unauthenticated));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));

    await waitFor(() => expect(screen.getByTestId("initialized")).toHaveTextContent("yes"));
    expect(clearAccessToken).toHaveBeenCalled();
    // What was kept for the session goes with it.
    expect(readingCopy.clearReadingCopy).toHaveBeenCalled();
    expect(screen.getByTestId("unreachable")).toHaveTextContent("no");
    expect(screen.getByTestId("user")).toHaveTextContent("none");
  });

  it("deletes what was kept when the session cannot be renewed", async () => {
    // The short-lived token has run out and the server refuses to issue another: the session was revoked.
    vi.mocked(refreshAccessToken).mockRejectedValueOnce(new ConnectError("session revoked", Code.Unauthenticated));

    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));

    await waitFor(() => expect(screen.getByTestId("initialized")).toHaveTextContent("yes"));
    expect(readingCopy.clearReadingCopy).toHaveBeenCalled();
    expect(readingCopy.loadSnapshot).not.toHaveBeenCalled();
    expect(screen.getByTestId("user")).toHaveTextContent("none");
  });

  it("waits, signed in, when the server fails without refusing the session", async () => {
    // A 500 says nothing about the session. The app waits and tries again; nothing is deleted.
    vi.mocked(refreshAccessToken).mockRejectedValueOnce(new ConnectError("database is locked", Code.Internal));
    readingCopy.loadSnapshot.mockResolvedValue(undefined);

    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));

    await waitFor(() => expect(screen.getByTestId("unreachable")).toHaveTextContent("yes"));
    expect(readingCopy.clearReadingCopy).not.toHaveBeenCalled();
    expect(clearAccessToken).not.toHaveBeenCalled();
    expect(screen.getByTestId("initialized")).toHaveTextContent("no");
  });

  it("starts from the kept copy, signed in, when reading the user fails with a server error", async () => {
    authState.hasToken = true;
    clients.getCurrentUser.mockRejectedValue(new ConnectError("database is locked", Code.Internal));
    readingCopy.loadSnapshot.mockResolvedValue({
      user: "users/alice",
      value: { currentUser: { name: "users/alice", username: "alice" }, userGeneralSetting: undefined },
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));

    await waitFor(() => expect(screen.getByTestId("user")).toHaveTextContent("users/alice"));
    expect(screen.getByTestId("from-snapshot")).toHaveTextContent("yes");
    expect(readingCopy.clearReadingCopy).not.toHaveBeenCalled();
    expect(clearAccessToken).not.toHaveBeenCalled();
  });

  it("still ends the session when the server refuses it", async () => {
    authState.hasToken = true;
    clients.getCurrentUser.mockRejectedValue(new ConnectError("session revoked", Code.Unauthenticated));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));

    await waitFor(() => expect(screen.getByTestId("initialized")).toHaveTextContent("yes"));
    expect(screen.getByTestId("user")).toHaveTextContent("none");
    expect(readingCopy.clearReadingCopy).toHaveBeenCalled();
    expect(clearAccessToken).toHaveBeenCalled();
  });

  it("does not start as another account from the kept copy", async () => {
    // The server confirmed bob and then stopped answering. What is kept is alice's.
    authState.hasToken = true;
    clients.getCurrentUser.mockResolvedValue({ user: { name: "users/bob", username: "bob" } });
    clients.listUserSettings.mockRejectedValue(new TransportError(new TypeError("Failed to fetch")));
    readingCopy.loadSnapshot.mockResolvedValue({
      user: "users/alice",
      value: { currentUser: { name: "users/alice", username: "alice" }, userGeneralSetting: undefined },
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));

    await waitFor(() => expect(screen.getByTestId("unreachable")).toHaveTextContent("yes"));
    expect(screen.getByTestId("user")).not.toHaveTextContent("users/alice");
    expect(screen.getByTestId("from-snapshot")).toHaveTextContent("no");
  });

  it("does not let an older start write its settings over a newer one's", async () => {
    authState.hasToken = true;
    clients.getCurrentUser.mockResolvedValue({ user: { name: "users/alice", username: "alice" } });
    const settingsWith = (locale: string) => ({ userSettings: [{ value: { case: "generalSetting", value: { locale } } }] });
    let answerFirst: (value: unknown) => void = () => undefined;
    clients.listUserSettings
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce(settingsWith("fr"));

    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));
    await waitFor(() => expect(clients.listUserSettings).toHaveBeenCalledTimes(1));
    // A second start for the same user, whose settings arrive first.
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));
    await waitFor(() => expect(screen.getByTestId("locale")).toHaveTextContent("fr"));

    // The first start's answer comes late, with what the settings were before.
    answerFirst(settingsWith("de"));
    await waitFor(() => expect(clients.listUserSettings).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(screen.getByTestId("locale")).toHaveTextContent("fr");
    expect(screen.getByTestId("initialized")).toHaveTextContent("yes");
  });

  it("starts nothing while a sign-out is under way, and keeps nothing of the account after it", async () => {
    authState.hasToken = true;
    clients.getCurrentUser.mockResolvedValue({ user: { name: "users/alice", username: "alice" } });
    clients.listUserSettings.mockResolvedValue({ userSettings: [] });
    let finishSignOut: () => void = () => undefined;
    clients.signOut.mockImplementation(() => new Promise<void>((resolve) => (finishSignOut = resolve)));

    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));
    await waitFor(() => expect(screen.getByTestId("user")).toHaveTextContent("users/alice"));
    readingCopy.saveSnapshot.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "sign out" }));
    // The server has not answered the sign-out yet, and something asks for a start.
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(clients.getCurrentUser).toHaveBeenCalledTimes(1);

    finishSignOut();
    await waitFor(() => expect(screen.getByTestId("user")).toHaveTextContent("none"));
    expect(readingCopy.saveSnapshot).not.toHaveBeenCalled();
    expect(readingCopy.clearReadingCopy).toHaveBeenCalled();
  });

  it("does not keep an account whose session the server has ended, when offline reading is turned on later", async () => {
    const { updateDevicePreferences } = await import("@/lib/device-preferences");
    updateDevicePreferences({ keepOnDevice: false });
    authState.hasToken = true;
    clients.getCurrentUser.mockResolvedValueOnce({ user: { name: "users/alice", username: "alice" } });
    clients.listUserSettings.mockResolvedValue({ userSettings: [] });

    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));
    await waitFor(() => expect(screen.getByTestId("user")).toHaveTextContent("users/alice"));

    // The next start finds the session refused.
    clients.getCurrentUser.mockRejectedValueOnce(new ConnectError("session revoked", Code.Unauthenticated));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));
    await waitFor(() => expect(screen.getByTestId("user")).toHaveTextContent("none"));
    readingCopy.saveSnapshot.mockClear();

    // Offline reading is turned on, here or in another tab.
    updateDevicePreferences({ keepOnDevice: true });

    expect(readingCopy.saveSnapshot).not.toHaveBeenCalled();
  });

  it("saves nothing when offline reading is turned on while a sign-out is still clearing the copy", async () => {
    const { updateDevicePreferences } = await import("@/lib/device-preferences");
    updateDevicePreferences({ keepOnDevice: false });
    authState.hasToken = true;
    clients.getCurrentUser.mockResolvedValue({ user: { name: "users/alice", username: "alice" } });
    clients.listUserSettings.mockResolvedValue({ userSettings: [] });
    clients.signOut.mockResolvedValue({});
    let finishClearing: () => void = () => undefined;
    readingCopy.clearReadingCopy.mockImplementationOnce(() => new Promise<void>((resolve) => (finishClearing = resolve)));

    render(<Probe />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));
    await waitFor(() => expect(screen.getByTestId("user")).toHaveTextContent("users/alice"));
    readingCopy.saveSnapshot.mockClear();

    fireEvent.click(screen.getByRole("button", { name: "sign out" }));
    await waitFor(() => expect(readingCopy.clearReadingCopy).toHaveBeenCalled());
    // The copy is still being cleared when the switch is turned on, here or in another tab,
    // and something asks for a start.
    updateDevicePreferences({ keepOnDevice: true });
    fireEvent.click(screen.getByRole("button", { name: "initialize" }));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(readingCopy.saveSnapshot).not.toHaveBeenCalled();
    expect(clients.getCurrentUser).toHaveBeenCalledTimes(1);

    finishClearing();
    await waitFor(() => expect(screen.getByTestId("user")).toHaveTextContent("none"));
    expect(readingCopy.saveSnapshot).not.toHaveBeenCalled();
  });
});
