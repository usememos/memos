import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import UpdateAccountDialog from "@/components/UpdateAccountDialog";
import { UserSchema } from "@/types/proto/api/user_service_pb";

const state = vi.hoisted(() => ({
  toast: vi.fn(),
  updateUser: vi.fn(),
  setCurrentUser: vi.fn(),
  convertFileToBase64: vi.fn(),
}));

const currentUser = create(UserSchema, {
  name: "users/alice",
  username: "alice",
  displayName: "Alice",
  email: "alice@example.com",
  description: "",
});

vi.mock("@/hooks/useCurrentUser", () => ({ default: () => currentUser }));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ setCurrentUser: state.setCurrentUser }),
}));

vi.mock("@/contexts/InstanceContext", () => ({
  useInstance: () => ({ generalSetting: { disallowChangeUsername: false, disallowChangeNickname: false } }),
}));

vi.mock("@/hooks/useUserQueries", () => ({
  useUpdateUser: () => ({ mutateAsync: state.updateUser }),
}));

vi.mock("@/lib/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/browser")>()),
  convertFileToBase64: state.convertFileToBase64,
}));

vi.mock("@/lib/toast", () => ({ showErrorToast: state.toast, toast: { add: vi.fn() } }));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string) => key,
}));

describe("UpdateAccountDialog", () => {
  beforeEach(() => {
    state.updateUser.mockReset().mockImplementation(async ({ user }) => user);
    state.setCurrentUser.mockReset();
    state.toast.mockReset();
    currentUser.username = "alice";
    state.convertFileToBase64.mockReset();
  });

  it("clears the file input after a choice, so the same image can be chosen again", async () => {
    state.convertFileToBase64.mockResolvedValue("data:image/png;base64,YXZhdGFy");
    render(<UpdateAccountDialog open onOpenChange={vi.fn()} />);
    const avatarInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    // A real file input keeps the chosen file's path as its value until it is cleared.
    const clear = vi.fn();
    Object.defineProperty(avatarInput, "value", { configurable: true, get: () => "C:\\fakepath\\avatar.png", set: clear });

    fireEvent.change(avatarInput, { target: { files: [new File(["avatar"], "avatar.png", { type: "image/png" })] } });

    await waitFor(() => expect(clear).toHaveBeenCalledWith(""));
  });

  it("clears the file input after an image that is too large", () => {
    render(<UpdateAccountDialog open onOpenChange={vi.fn()} />);
    const avatarInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const clear = vi.fn();
    Object.defineProperty(avatarInput, "value", { configurable: true, get: () => "C:\\fakepath\\large.png", set: clear });
    const image = new File(["avatar"], "large.png", { type: "image/png" });
    Object.defineProperty(image, "size", { value: 2 * 1024 * 1024 + 1 });

    fireEvent.change(avatarInput, { target: { files: [image] } });

    expect(screen.getByText("setting.account.avatar-too-large")).toBeInTheDocument();
    expect(clear).toHaveBeenCalledWith("");
  });

  it("keeps the avatar input reachable by keyboard and named", () => {
    render(<UpdateAccountDialog open onOpenChange={vi.fn()} />);
    const avatarInput = screen.getByLabelText("common.avatar");

    expect(avatarInput).toHaveAttribute("type", "file");
    // `invisible` (visibility: hidden) would take the input out of the tab order.
    expect(avatarInput).not.toHaveClass("invisible");
    expect(avatarInput).toHaveClass("mu-visually-hidden");
  });

  it("drops an avatar read that finishes after the dialog was cancelled and reopened", async () => {
    let finishRead: (dataUrl: string) => void = () => {};
    state.convertFileToBase64.mockReturnValue(new Promise<string>((resolve) => (finishRead = resolve)));
    const onOpenChange = vi.fn();
    const { rerender } = render(<UpdateAccountDialog open onOpenChange={onOpenChange} />);

    const avatarInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(avatarInput, { target: { files: [new File(["avatar"], "avatar.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    rerender(<UpdateAccountDialog open={false} onOpenChange={onOpenChange} />);
    rerender(<UpdateAccountDialog open onOpenChange={onOpenChange} />);

    // The read from the cancelled opening finishes only now.
    await act(async () => finishRead("data:image/png;base64,Y2FuY2VsbGVk"));

    fireEvent.change(document.getElementById("description")!, { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(state.updateUser).toHaveBeenCalledTimes(1));
    expect(state.updateUser.mock.calls[0][0].updateMask).toEqual(["description"]);
  });

  it("does not save a cancelled edit with a later change", async () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(<UpdateAccountDialog open onOpenChange={onOpenChange} />);

    fireEvent.change(document.getElementById("displayName")!, { target: { value: "Typo" } });
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    rerender(<UpdateAccountDialog open={false} onOpenChange={onOpenChange} />);

    // Reopen to change only the description.
    rerender(<UpdateAccountDialog open onOpenChange={onOpenChange} />);
    expect(document.getElementById("displayName")).toHaveValue("Alice");
    fireEvent.change(document.getElementById("description")!, { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    await waitFor(() => expect(state.updateUser).toHaveBeenCalledTimes(1));
    expect(state.updateUser.mock.calls[0][0].updateMask).toEqual(["description"]);
  });

  it.each(["username", "avatar"] as const)("clears %s validation when reopened", (field) => {
    const onOpenChange = vi.fn();
    const { rerender } = render(<UpdateAccountDialog open onOpenChange={onOpenChange} />);
    const message = field === "username" ? "message.fill-all" : "setting.account.avatar-too-large";
    if (field === "username") {
      fireEvent.change(document.getElementById("username")!, { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    } else {
      const image = new File(["avatar"], "large.png", { type: "image/png" });
      Object.defineProperty(image, "size", { value: 3 * 1024 * 1024 });
      fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [image] } });
    }
    expect(screen.getByText(message)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    rerender(<UpdateAccountDialog open={false} onOpenChange={onOpenChange} />);
    rerender(<UpdateAccountDialog open onOpenChange={onOpenChange} />);
    expect(screen.queryByText(message)).toBeNull();
    expect(document.getElementById("username")).toHaveValue("alice");
  });

  const saveUsername = (username: string) => {
    fireEvent.change(document.getElementById("username")!, { target: { value: username } });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
  };

  it("explains the username format under the field without asking the server", () => {
    render(<UpdateAccountDialog open onOpenChange={vi.fn()} />);
    saveUsername("jean dupont");

    expect(screen.getByRole("alert")).toHaveTextContent("auth.username-invalid");
    expect(document.getElementById("username")).toHaveAttribute("aria-invalid", "true");
    expect(state.updateUser).not.toHaveBeenCalled();
  });

  it("says under the field that the username is taken, until it is edited", async () => {
    state.updateUser.mockRejectedValueOnce(new ConnectError("username is already in use", Code.AlreadyExists));
    render(<UpdateAccountDialog open onOpenChange={vi.fn()} />);
    saveUsername("bob");

    expect(await screen.findByRole("alert")).toHaveTextContent("auth.username-taken");
    expect(screen.queryByText("setting.account.email-in-use")).toBeNull();
    expect(state.toast).not.toHaveBeenCalled();

    fireEvent.change(document.getElementById("username")!, { target: { value: "bobby" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("drops the taken message when the same username is sent again", async () => {
    state.updateUser.mockRejectedValueOnce(new ConnectError("username is already in use", Code.AlreadyExists));
    state.updateUser.mockRejectedValueOnce(new ConnectError("email is already in use", Code.AlreadyExists));
    render(<UpdateAccountDialog open onOpenChange={vi.fn()} />);
    saveUsername("bob");
    expect(await screen.findByRole("alert")).toHaveTextContent("auth.username-taken");

    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    expect(await screen.findByText("setting.account.email-in-use")).toBeVisible();
    expect(screen.queryByText("auth.username-taken")).toBeNull();
  });

  it("does not call a newer username taken when an earlier one is refused", async () => {
    let refuse: (error: unknown) => void = () => {};
    state.updateUser.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)));
    render(<UpdateAccountDialog open onOpenChange={vi.fn()} />);
    saveUsername("bob");
    fireEvent.change(document.getElementById("username")!, { target: { value: "bobby" } });
    await act(async () => refuse(new ConnectError("username is already in use", Code.AlreadyExists)));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("still saves other changes when the current username predates the format rule", async () => {
    currentUser.username = "old_name";
    render(<UpdateAccountDialog open onOpenChange={vi.fn()} />);
    fireEvent.change(document.getElementById("description")!, { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    await waitFor(() => expect(state.updateUser).toHaveBeenCalledTimes(1));
    expect(state.updateUser.mock.calls[0][0].updateMask).toEqual(["description"]);
  });

  it("closes without asking the server when nothing was changed", () => {
    const onOpenChange = vi.fn();
    render(<UpdateAccountDialog open onOpenChange={onOpenChange} />);
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(state.updateUser).not.toHaveBeenCalled();
  });

  it("clears a server email error when reopened", async () => {
    state.updateUser.mockRejectedValueOnce(new ConnectError("email is already in use", Code.AlreadyExists));
    const onOpenChange = vi.fn();
    const { rerender } = render(<UpdateAccountDialog open onOpenChange={onOpenChange} />);
    fireEvent.change(document.getElementById("email")!, { target: { value: "taken@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    expect(await screen.findByText("setting.account.email-in-use")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    rerender(<UpdateAccountDialog open={false} onOpenChange={onOpenChange} />);
    rerender(<UpdateAccountDialog open onOpenChange={onOpenChange} />);
    expect(screen.queryByText("setting.account.email-in-use")).toBeNull();
    expect(document.getElementById("email")).toHaveValue("alice@example.com");
  });
});
