import { Code, ConnectError } from "@connectrpc/connect";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SignUp from "@/pages/SignUp";

const createUser = vi.hoisted(() => vi.fn());
const signIn = vi.hoisted(() => vi.fn());
const navigateTo = vi.hoisted(() => vi.fn());
const language = vi.hoisted(() => ({ current: "en" }));

vi.mock("@/auth-state", () => ({ setAccessToken: vi.fn() }));

vi.mock("@/connect", () => ({
  authServiceClient: { signIn },
  userServiceClient: { createUser },
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ initialize: vi.fn() }),
}));

vi.mock("@/contexts/InstanceContext", () => ({
  useInstance: () => ({ generalSetting: {}, profile: { needsSetup: false }, initialize: vi.fn() }),
}));

vi.mock("@/hooks/useNavigateTo", () => ({ default: () => navigateTo }));

vi.mock("@/components/AuthPageLayout", () => ({
  default: ({ children }: { children?: React.ReactNode }) => children,
  AuthLinkPrompt: () => null,
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string) => (language.current === "en" ? key : `${language.current}:${key}`),
  translate: (key: string) => key,
}));

const usernameField = () => screen.getByLabelText("common.username");

const page = () => (
  <MemoryRouter>
    <SignUp />
  </MemoryRouter>
);

const signUpAs = (username: string) => {
  const view = render(page());
  fireEvent.change(usernameField(), { target: { value: username } });
  fireEvent.change(screen.getByLabelText("common.password"), { target: { value: "secret" } });
  fireEvent.click(screen.getByRole("button", { name: "common.sign-up" }));
  return view;
};

describe("<SignUp>", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    language.current = "en";
    createUser.mockResolvedValue({});
    signIn.mockResolvedValue({});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("explains the username format under the field without asking the server", async () => {
    signUpAs("jane doe");

    expect(await screen.findByRole("alert")).toHaveTextContent("auth.username-invalid");
    expect(usernameField()).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("common.password")).not.toHaveAttribute("aria-invalid", "true");
    expect(createUser).not.toHaveBeenCalled();
  });

  it("says under the field that the username is taken, until it is edited", async () => {
    createUser.mockRejectedValue(new ConnectError("username is already in use", Code.AlreadyExists));
    signUpAs("jane");

    expect(await screen.findByRole("alert")).toHaveTextContent("auth.username-taken");
    expect(usernameField()).toHaveAttribute("aria-invalid", "true");
    expect(signIn).not.toHaveBeenCalled();

    fireEvent.change(usernameField(), { target: { value: "jane2" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("drops the taken message when the same username is sent again", async () => {
    createUser.mockRejectedValueOnce(new ConnectError("username is already in use", Code.AlreadyExists));
    signIn.mockRejectedValue(new ConnectError("sign-in failed", Code.Internal));
    signUpAs("jane");
    expect(await screen.findByRole("alert")).toHaveTextContent("auth.username-taken");

    fireEvent.click(screen.getByRole("button", { name: "common.sign-up" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("sign-in failed"));
    expect(usernameField()).not.toHaveAttribute("aria-invalid", "true");
  });

  it("translates the username error again when the language changes", async () => {
    const { rerender } = signUpAs("jane doe");
    expect(await screen.findByRole("alert")).toHaveTextContent("auth.username-invalid");

    language.current = "fr";
    rerender(page());
    expect(screen.getByRole("alert")).toHaveTextContent("fr:auth.username-invalid");
  });

  it("keeps showing any other failure with the server's message", async () => {
    createUser.mockRejectedValue(new ConnectError("user registration is not allowed", Code.PermissionDenied));
    signUpAs("jane");

    expect(await screen.findByRole("alert")).toHaveTextContent("user registration is not allowed");
    expect(usernameField()).not.toHaveAttribute("aria-invalid", "true");
  });

  it("creates the account and signs in with a valid username", async () => {
    signUpAs("jane-doe");

    await waitFor(() => expect(navigateTo).toHaveBeenCalled());
    expect(createUser).toHaveBeenCalledOnce();
    expect(signIn).toHaveBeenCalledOnce();
  });
});
