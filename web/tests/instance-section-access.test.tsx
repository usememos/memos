import { create } from "@bufbuild/protobuf";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InstanceSection from "@/components/Settings/InstanceSection";
import { type ConfigurationStatus, ConfigurationStatusSchema, InstanceAccessMode } from "@/types/proto/api/instance_service_pb";

const instance = vi.hoisted(() => ({
  accessSetting: { accessMode: 1 },
  generalSetting: {
    additionalScript: "",
    additionalStyle: "",
    customProfile: undefined as { title: string } | undefined,
    disallowChangeNickname: false,
    disallowChangeUsername: false,
    disallowPasswordAuth: false,
    disallowUserRegistration: false,
    weekStartDayOffset: 0,
  },
  profile: { demo: false },
  fetchSetting: vi.fn(),
  updateSetting: vi.fn(),
}));
const listIdentityProviders = vi.hoisted(() => vi.fn());
const configuration = vi.hoisted(() => ({ status: undefined as ConfigurationStatus | undefined }));

vi.mock("@/contexts/InstanceContext", () => ({
  useInstance: () => instance,
}));

vi.mock("@/connect", () => ({
  identityProviderServiceClient: {
    listIdentityProviders,
  },
}));

vi.mock("@/hooks/useConfigurationQueries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useConfigurationQueries")>();
  return {
    ...actual,
    useConfigurationStatus: () => configuration.status,
    useManagedResource: (name: string) => actual.findManagedResource(configuration.status, name),
  };
});

vi.mock("@/components/UpdateCustomizedProfileDialog", () => ({ default: () => null }));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string) => key,
}));

describe("<InstanceSection> access setting", () => {
  beforeEach(() => {
    instance.accessSetting.accessMode = InstanceAccessMode.PRIVATE;
    instance.generalSetting.disallowPasswordAuth = false;
    instance.generalSetting.customProfile = undefined;
    listIdentityProviders.mockResolvedValue({ identityProviders: [] });
    instance.fetchSetting.mockReset().mockResolvedValue(undefined);
    instance.updateSetting.mockReset().mockResolvedValue(undefined);
    configuration.status = undefined;
  });

  it("saves public access through the dedicated ACCESS setting", async () => {
    render(<InstanceSection />);

    fireEvent.click(screen.getAllByRole("checkbox")[0]);
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    await waitFor(() => expect(instance.updateSetting).toHaveBeenCalledTimes(1));
    const setting = instance.updateSetting.mock.calls[0][0];
    expect(setting.name).toBe("instance/settings/ACCESS");
    expect(setting.value.case).toBe("accessSetting");
    expect(setting.value.value.accessMode).toBe(InstanceAccessMode.PUBLIC);
    expect(instance.fetchSetting).not.toHaveBeenCalled();
  });

  it("requires a provider before disabling passwords", () => {
    render(<InstanceSection />);
    expect(screen.getByRole("checkbox", { name: "setting.instance.disallow-password-auth" })).toHaveAttribute("aria-disabled", "true");
  });

  it("confirms disabling passwords before saving any settings and preserves edits on cancel", async () => {
    listIdentityProviders.mockResolvedValue({ identityProviders: [{ name: "identity-providers/company" }] });
    render(<InstanceSection />);
    const password = screen.getByRole("checkbox", { name: "setting.instance.disallow-password-auth" });
    await waitFor(() => expect(password).not.toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(screen.getByRole("checkbox", { name: "setting.instance.allow-public-access" }));
    fireEvent.click(password);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    const save = screen.getByRole("button", { name: "common.save" });
    fireEvent.click(save);
    expect(await screen.findByRole("alertdialog")).toHaveAccessibleDescription("setting.instance.disallow-password-auth-warning");
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(instance.updateSetting).not.toHaveBeenCalled();
    expect(password).toBeChecked();

    fireEvent.click(save);
    fireEvent.click(await screen.findByRole("button", { name: "setting.instance.disallow-password-auth" }));
    await waitFor(() => expect(instance.updateSetting).toHaveBeenCalledTimes(2));
    expect(instance.updateSetting.mock.calls[0][0].value.value.disallowPasswordAuth).toBe(true);
    expect(instance.updateSetting.mock.calls[1][0].value.value.accessMode).toBe(InstanceAccessMode.PUBLIC);
  });

  it("re-enables passwords without confirmation even when no provider remains", async () => {
    instance.generalSetting.disallowPasswordAuth = true;
    render(<InstanceSection />);
    fireEvent.click(screen.getByRole("checkbox", { name: "setting.instance.disallow-password-auth" }));
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(instance.updateSetting).toHaveBeenCalledOnce());
    expect(instance.updateSetting.mock.calls[0][0].value.value.disallowPasswordAuth).toBe(false);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("keeps unsaved edits when the customize dialog saves the instance name", async () => {
    const { rerender } = render(<InstanceSection />);
    fireEvent.change(screen.getByPlaceholderText("setting.system.additional-style-placeholder"), {
      target: { value: "body { color: teal }" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "setting.instance.disallow-change-nickname" }));

    instance.generalSetting = { ...instance.generalSetting, customProfile: { title: "Team notes" } };
    rerender(<InstanceSection />);

    expect(screen.getByText("Team notes")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("setting.system.additional-style-placeholder")).toHaveValue("body { color: teal }");
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    await waitFor(() => expect(instance.updateSetting).toHaveBeenCalledOnce());
    expect(instance.updateSetting.mock.calls[0][0].value.value).toMatchObject({
      additionalStyle: "body { color: teal }",
      disallowChangeNickname: true,
      customProfile: { title: "Team notes" },
    });
  });

  it("orders general settings before access policies and custom code", () => {
    render(<InstanceSection />);

    const groupHeadings = screen.getAllByRole("heading", { level: 4 });
    expect(groupHeadings.map((heading) => heading.textContent)).toEqual([
      "common.basic",
      "setting.instance.access-title",
      "setting.system.custom-code-title",
    ]);

    const weekStartDay = screen.getByText("setting.instance.week-start-day");
    const accessHeading = screen.getByRole("heading", { level: 4, name: "setting.instance.access-title" });
    expect(weekStartDay.compareDocumentPosition(accessHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("locks fields configuration manages and leaves released ones editable", () => {
    configuration.status = create(ConfigurationStatusSchema, {
      serial: 1n,
      managedResources: [
        {
          resource: "instance/settings/GENERAL",
          source: "instance.json",
          managedFields: ["*"],
          ignoredFields: ["generalSetting.additionalStyle"],
        },
      ],
    });
    render(<InstanceSection />);

    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes[0]).not.toHaveAttribute("aria-disabled");
    // Base UI checkboxes are spans that report being disabled through ARIA.
    expect(checkboxes[1]).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "common.edit" })).toBeDisabled();
    expect(screen.getByPlaceholderText("setting.system.additional-style-placeholder")).not.toBeDisabled();
    expect(screen.getByPlaceholderText("setting.system.additional-script-placeholder")).toBeDisabled();
    // Basic, access, and custom code each have a managed field, so each names the file.
    expect(screen.getAllByText("instance.json")).toHaveLength(3);
  });
});
