import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import CreateUserDialog from "@/components/CreateUserDialog";
import { User_Role, UserSchema } from "@/types/proto/api/user_service_pb";

const state = vi.hoisted(() => ({
  toast: vi.fn(),
  createUser: vi.fn(),
  updateUser: vi.fn(),
  managed: false,
  disallowPasswordAuth: false,
}));

vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ generalSetting: state }) }));

vi.mock("@/connect", () => ({
  userServiceClient: { createUser: state.createUser, updateUser: state.updateUser },
}));

vi.mock("@/hooks/useConfigurationQueries", () => ({
  useManagedResource: () => undefined,
  isFieldManaged: (_resource: unknown, field: string) => state.managed && field === "role",
}));

vi.mock("@/lib/toast", () => ({ showErrorToast: state.toast, toast: { add: vi.fn() } }));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string) => key,
  translate: (key: string) => key,
}));

describe("CreateUserDialog", () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn(() => false);
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();
  });

  beforeEach(() => {
    state.managed = false;
    state.disallowPasswordAuth = false;
    state.createUser.mockReset().mockResolvedValue(undefined);
    state.updateUser.mockReset().mockResolvedValue(undefined);
    state.toast.mockReset();
  });

  const user = create(UserSchema, { name: "users/alice", username: "alice", role: User_Role.USER });

  it("updates only the role after selecting an admin", async () => {
    render(<CreateUserDialog open onOpenChange={vi.fn()} user={user} />);

    fireEvent.click(screen.getByRole("combobox", { name: "common.role" }));
    const option = await screen.findByRole("option", { name: "setting.member.admin" });
    fireEvent.pointerDown(option, { pointerType: "mouse" });
    fireEvent.click(option);
    fireEvent.click(screen.getByRole("button", { name: "common.confirm" }));

    await waitFor(() =>
      expect(state.updateUser).toHaveBeenCalledWith({
        user: expect.objectContaining({ name: "users/alice", role: User_Role.ADMIN }),
        updateMask: expect.objectContaining({ paths: ["role"] }),
      }),
    );
  });

  it("drops pending password changes when password sign-in is disabled and still saves other fields", async () => {
    const props = { open: true, onOpenChange: vi.fn(), user };
    const { rerender } = render(<CreateUserDialog {...props} />);
    fireEvent.change(screen.getByPlaceholderText("common.password"), { target: { value: "do-not-send" } });
    state.disallowPasswordAuth = true;
    rerender(<CreateUserDialog {...props} />);
    expect(screen.queryByPlaceholderText("common.password")).not.toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("common.username"), { target: { value: "renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "common.confirm" }));
    await waitFor(() =>
      expect(state.updateUser).toHaveBeenCalledWith({
        user: expect.objectContaining({ name: "users/alice", username: "renamed", password: "" }),
        updateMask: expect.objectContaining({ paths: ["username"] }),
      }),
    );
  });

  it("closes without asking the server when nothing was changed", () => {
    const onOpenChange = vi.fn();
    render(<CreateUserDialog open onOpenChange={onOpenChange} user={user} />);
    fireEvent.click(screen.getByRole("button", { name: "common.confirm" }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(state.updateUser).not.toHaveBeenCalled();
  });

  it("does not send a password typed into a cancelled edit", async () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(<CreateUserDialog open onOpenChange={onOpenChange} user={user} />);

    fireEvent.change(screen.getByPlaceholderText("common.password"), { target: { value: "typed-then-cancelled" } });
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    rerender(<CreateUserDialog open={false} onOpenChange={onOpenChange} user={user} />);

    // Reopen the same member to change only the role.
    rerender(<CreateUserDialog open onOpenChange={onOpenChange} user={user} />);
    expect(screen.getByPlaceholderText("common.password")).toHaveValue("");
    fireEvent.click(screen.getByRole("combobox", { name: "common.role" }));
    const option = await screen.findByRole("option", { name: "setting.member.admin" });
    fireEvent.pointerDown(option, { pointerType: "mouse" });
    fireEvent.click(option);
    fireEvent.click(screen.getByRole("button", { name: "common.confirm" }));

    await waitFor(() => expect(state.updateUser).toHaveBeenCalledTimes(1));
    expect(state.updateUser.mock.calls[0][0].updateMask.paths).toEqual(["role"]);
  });

  it("titles the dialog with one phrase per mode, so each locale can order the words", () => {
    const { rerender } = render(<CreateUserDialog open onOpenChange={vi.fn()} />);
    expect(screen.getByText("setting.member.create-user")).toBeInTheDocument();

    rerender(<CreateUserDialog open onOpenChange={vi.fn()} user={user} />);
    expect(screen.getByText("setting.member.edit-user")).toBeInTheDocument();
  });

  it("shows and sends the user role by default, also when reopened after choosing admin", async () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(<CreateUserDialog open onOpenChange={onOpenChange} />);
    expect(screen.getByRole("combobox", { name: "common.role" })).toHaveTextContent("setting.member.user");

    fireEvent.click(screen.getByRole("combobox", { name: "common.role" }));
    const option = await screen.findByRole("option", { name: "setting.member.admin" });
    fireEvent.pointerDown(option, { pointerType: "mouse" });
    fireEvent.click(option);
    expect(screen.getByRole("combobox", { name: "common.role" })).toHaveTextContent("setting.member.admin");
    rerender(<CreateUserDialog open={false} onOpenChange={onOpenChange} />);
    rerender(<CreateUserDialog open onOpenChange={onOpenChange} />);

    expect(screen.getByRole("combobox", { name: "common.role" })).toHaveTextContent("setting.member.user");
    fireEvent.change(screen.getByPlaceholderText("common.username"), { target: { value: "bob" } });
    fireEvent.change(screen.getByPlaceholderText("common.password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "common.confirm" }));
    await waitFor(() =>
      expect(state.createUser).toHaveBeenCalledWith({ user: expect.objectContaining({ username: "bob", role: User_Role.USER }) }),
    );
  });

  it("starts empty when reopened after creating a user", async () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(<CreateUserDialog open onOpenChange={onOpenChange} />);

    fireEvent.change(screen.getByPlaceholderText("common.username"), { target: { value: "bob" } });
    fireEvent.change(screen.getByPlaceholderText("common.password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "common.confirm" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    rerender(<CreateUserDialog open={false} onOpenChange={onOpenChange} />);

    rerender(<CreateUserDialog open onOpenChange={onOpenChange} />);
    expect(screen.getByPlaceholderText("common.username")).toHaveValue("");
    expect(screen.getByPlaceholderText("common.password")).toHaveValue("");
  });

  it("clears validation errors when the create dialog reopens", () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(<CreateUserDialog open onOpenChange={onOpenChange} />);
    fireEvent.click(screen.getByRole("button", { name: "common.confirm" }));
    expect(screen.getByText("setting.member.username-password-required")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    rerender(<CreateUserDialog open={false} onOpenChange={onOpenChange} />);
    rerender(<CreateUserDialog open onOpenChange={onOpenChange} />);
    expect(screen.queryByText("setting.member.username-password-required")).toBeNull();
    expect(screen.getByPlaceholderText("common.username")).not.toHaveAttribute("aria-invalid", "true");
  });

  const fillAndConfirm = (username: string) => {
    fireEvent.change(screen.getByPlaceholderText("common.username"), { target: { value: username } });
    fireEvent.change(screen.getByPlaceholderText("common.password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "common.confirm" }));
  };

  it.each([
    ["creating", undefined],
    ["editing", user],
  ])("explains the username format under the field when %s, without asking the server", (_mode, initialUser) => {
    render(<CreateUserDialog open onOpenChange={vi.fn()} user={initialUser} />);
    fillAndConfirm("jean dupont");

    expect(screen.getByRole("alert")).toHaveTextContent("auth.username-invalid");
    expect(screen.getByPlaceholderText("common.username")).toHaveAttribute("aria-invalid", "true");
    expect(state.createUser).not.toHaveBeenCalled();
    expect(state.updateUser).not.toHaveBeenCalled();
  });

  it.each([
    ["creating", undefined],
    ["editing", user],
  ])("says under the field that the username is taken when %s, until it is edited", async (_mode, initialUser) => {
    const taken = new ConnectError("username is already in use", Code.AlreadyExists);
    state.createUser.mockRejectedValue(taken);
    state.updateUser.mockRejectedValue(taken);
    render(<CreateUserDialog open onOpenChange={vi.fn()} user={initialUser} />);
    fillAndConfirm("bob");

    expect(await screen.findByRole("alert")).toHaveTextContent("auth.username-taken");
    expect(state.toast).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "common.confirm" })).toBeEnabled();

    fireEvent.change(screen.getByPlaceholderText("common.username"), { target: { value: "bobby" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("drops the taken message when the same username is sent again", async () => {
    state.createUser.mockRejectedValueOnce(new ConnectError("username is already in use", Code.AlreadyExists));
    state.createUser.mockRejectedValueOnce(new ConnectError("database is locked", Code.Internal));
    render(<CreateUserDialog open onOpenChange={vi.fn()} />);
    fillAndConfirm("bob");
    expect(await screen.findByRole("alert")).toHaveTextContent("auth.username-taken");

    fireEvent.click(screen.getByRole("button", { name: "common.confirm" }));
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith("database is locked"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not call a newer username taken when an earlier one is refused", async () => {
    let refuse: (error: unknown) => void = () => {};
    state.createUser.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)));
    render(<CreateUserDialog open onOpenChange={vi.fn()} />);
    fillAndConfirm("bob");
    fireEvent.change(screen.getByPlaceholderText("common.username"), { target: { value: "bobby" } });
    await act(async () => refuse(new ConnectError("username is already in use", Code.AlreadyExists)));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "common.confirm" })).toBeEnabled();
  });

  it("still saves other changes to a user whose username predates the format rule", async () => {
    const legacy = create(UserSchema, { name: "users/old_name", username: "old_name", role: User_Role.USER });
    render(<CreateUserDialog open onOpenChange={vi.fn()} user={legacy} />);
    fireEvent.change(screen.getByPlaceholderText("common.password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "common.confirm" }));

    await waitFor(() => expect(state.updateUser).toHaveBeenCalledTimes(1));
    expect(state.updateUser.mock.calls[0][0].updateMask.paths).toEqual(["password"]);
  });

  it("keeps a role managed by configuration disabled", () => {
    state.managed = true;
    render(<CreateUserDialog open onOpenChange={vi.fn()} user={user} />);

    expect(screen.getByRole("combobox", { name: "common.role" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "common.role" })).toHaveTextContent("setting.member.user");
  });
});
