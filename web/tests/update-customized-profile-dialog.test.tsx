import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import UpdateCustomizedProfileDialog from "@/components/UpdateCustomizedProfileDialog";

const state = vi.hoisted(() => ({
  generalSetting: { customProfile: { title: "Team notes", logoUrl: "", description: "" } },
  updateSetting: vi.fn(),
  toastAdd: vi.fn(),
}));

vi.mock("@/contexts/InstanceContext", () => ({
  useInstance: () => ({ generalSetting: state.generalSetting, updateSetting: state.updateSetting }),
}));
vi.mock("@/lib/toast", () => ({ toast: { add: state.toastAdd, close: vi.fn() }, showErrorToast: vi.fn() }));
vi.mock("@/utils/i18n", () => ({
  findNearestMatchedLanguage: (language: string) => language || "en",
  useTranslate: () => (key: string) => key,
}));

const nameField = () => screen.getByLabelText("setting.system.server-name") as HTMLInputElement;

describe("<UpdateCustomizedProfileDialog>", () => {
  beforeEach(() => {
    state.generalSetting = { customProfile: { title: "Team notes", logoUrl: "", description: "" } };
    state.updateSetting.mockReset().mockResolvedValue(undefined);
    state.toastAdd.mockReset();
  });

  it("starts again from the saved profile when it is reopened after a cancelled edit", () => {
    const { rerender } = render(<UpdateCustomizedProfileDialog open onOpenChange={vi.fn()} />);
    fireEvent.change(nameField(), { target: { value: "Discarded name" } });

    rerender(<UpdateCustomizedProfileDialog open={false} onOpenChange={vi.fn()} />);
    rerender(<UpdateCustomizedProfileDialog open onOpenChange={vi.fn()} />);

    expect(nameField().value).toBe("Team notes");
  });

  it("keeps what is being typed when the settings refresh while it is open", () => {
    const { rerender } = render(<UpdateCustomizedProfileDialog open onOpenChange={vi.fn()} />);
    fireEvent.change(nameField(), { target: { value: "Half typed" } });

    state.generalSetting = { customProfile: { title: "Team notes", logoUrl: "", description: "" } };
    rerender(<UpdateCustomizedProfileDialog open onOpenChange={vi.fn()} />);

    expect(nameField().value).toBe("Half typed");
  });

  it("reports a successful save once and closes", async () => {
    const onOpenChange = vi.fn();
    render(<UpdateCustomizedProfileDialog open onOpenChange={onOpenChange} />);
    fireEvent.change(nameField(), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(state.updateSetting).toHaveBeenCalledTimes(1);
    expect(state.toastAdd).toHaveBeenCalledExactlyOnceWith({ title: "message.update-succeed", type: "success" });
  });

  it("names the saving state in the app's language", async () => {
    let finish: () => void = () => {};
    state.updateSetting.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    render(<UpdateCustomizedProfileDialog open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    expect(await screen.findByRole("button", { name: "editor.saving" })).toBeDisabled();
    expect(screen.queryByText("Saving...")).not.toBeInTheDocument();
    finish();
    await waitFor(() => expect(state.toastAdd).toHaveBeenCalled());
  });

  it("refuses an empty name with a translated message and saves nothing", () => {
    render(<UpdateCustomizedProfileDialog open onOpenChange={vi.fn()} />);
    fireEvent.change(nameField(), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    expect(screen.getByText("message.fill-all-required-fields")).toBeInTheDocument();
    expect(screen.queryByText("Title cannot be empty.")).not.toBeInTheDocument();
    expect(state.updateSetting).not.toHaveBeenCalled();
  });

  it("clears the name error when the dialog is reopened", () => {
    const { rerender } = render(<UpdateCustomizedProfileDialog open onOpenChange={vi.fn()} />);
    fireEvent.change(nameField(), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    rerender(<UpdateCustomizedProfileDialog open={false} onOpenChange={vi.fn()} />);
    rerender(<UpdateCustomizedProfileDialog open onOpenChange={vi.fn()} />);

    expect(screen.queryByText("message.fill-all-required-fields")).not.toBeInTheDocument();
  });
});
