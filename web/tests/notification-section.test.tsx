import { create } from "@bufbuild/protobuf";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import NotificationSection from "@/components/Settings/NotificationSection";
import {
  type ConfigurationStatus,
  type InstanceSetting_NotificationSetting,
  InstanceSetting_NotificationSetting_EmailSettingSchema,
  InstanceSetting_NotificationSettingSchema,
} from "@/types/proto/api/instance_service_pb";
import { type User, User_Role, UserSchema } from "@/types/proto/api/user_service_pb";

const state = vi.hoisted(() => ({
  currentUser: undefined as User | undefined,
  notificationSetting: undefined as unknown as InstanceSetting_NotificationSetting,
  configurationStatus: undefined as ConfigurationStatus | undefined,
  fetchSetting: vi.fn(),
  updateSetting: vi.fn(),
  testInstanceEmailSetting: vi.fn(),
  showErrorToast: vi.fn(),
  toastAdd: vi.fn(),
}));

vi.mock("@/contexts/InstanceContext", () => ({
  useInstance: () => ({
    notificationSetting: state.notificationSetting,
    fetchSetting: state.fetchSetting,
    updateSetting: state.updateSetting,
  }),
}));

vi.mock("@/hooks/useCurrentUser", () => ({
  default: () => state.currentUser,
}));

vi.mock("@/hooks/useConfigurationQueries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useConfigurationQueries")>();
  return {
    ...actual,
    useConfigurationStatus: () => state.configurationStatus,
    useManagedResource: (name: string) => actual.findManagedResource(state.configurationStatus, name),
  };
});

vi.mock("@/connect", () => ({
  instanceServiceClient: {
    testInstanceEmailSetting: state.testInstanceEmailSetting,
  },
}));

vi.mock("@/lib/toast", () => ({
  showErrorToast: state.showErrorToast,
  toast: { add: state.toastAdd, close: vi.fn() },
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string, params?: Record<string, unknown>) => (params?.email ? `${key}:${String(params.email)}` : key),
}));

const configuredNotificationSetting = () =>
  create(InstanceSetting_NotificationSettingSchema, {
    email: create(InstanceSetting_NotificationSetting_EmailSettingSchema, {
      enabled: true,
      smtpHost: "smtp.example.com",
      smtpPort: 587,
      smtpUsername: "mailer@example.com",
      smtpPassword: "",
      fromEmail: "noreply@example.com",
      useTls: true,
    }),
  });

describe("<NotificationSection> test email", () => {
  beforeEach(() => {
    state.currentUser = create(UserSchema, {
      name: "users/admin",
      username: "admin",
      email: "",
      role: User_Role.ADMIN,
    });
    state.notificationSetting = create(InstanceSetting_NotificationSettingSchema, {});
    state.configurationStatus = undefined;
    state.fetchSetting.mockReset().mockResolvedValue(undefined);
    state.updateSetting.mockReset().mockResolvedValue(undefined);
    state.testInstanceEmailSetting.mockReset().mockResolvedValue({});
    state.showErrorToast.mockReset();
    state.toastAdd.mockReset();
  });

  it("keeps Send test email disabled until required SMTP fields are filled", () => {
    render(<NotificationSection />);

    expect(screen.getByRole("button", { name: "setting.notification.test-email" })).toBeDisabled();
  });

  it("enables Send test email after saving SMTP settings even without an account email and shows a toast on click", () => {
    state.notificationSetting = configuredNotificationSetting();

    render(<NotificationSection />);

    const testButton = screen.getByRole("button", { name: "setting.notification.test-email" });
    expect(testButton).toBeEnabled();

    fireEvent.click(testButton);

    expect(state.showErrorToast).toHaveBeenCalledWith("setting.notification.test-email-missing-recipient");
    expect(state.testInstanceEmailSetting).not.toHaveBeenCalled();
  });

  it("treats a whitespace-only account email as missing when sending a test email", () => {
    state.currentUser = create(UserSchema, {
      name: "users/admin",
      username: "admin",
      email: "   ",
      role: User_Role.ADMIN,
    });
    state.notificationSetting = configuredNotificationSetting();

    render(<NotificationSection />);

    fireEvent.click(screen.getByRole("button", { name: "setting.notification.test-email" }));

    expect(state.showErrorToast).toHaveBeenCalledWith("setting.notification.test-email-missing-recipient");
    expect(state.testInstanceEmailSetting).not.toHaveBeenCalled();
  });

  it("sends a test email to the trimmed current user email address", async () => {
    state.currentUser = create(UserSchema, {
      name: "users/admin",
      username: "admin",
      email: "  admin@example.com  ",
      role: User_Role.ADMIN,
    });
    state.notificationSetting = configuredNotificationSetting();

    render(<NotificationSection />);

    fireEvent.click(screen.getByRole("button", { name: "setting.notification.test-email" }));

    await waitFor(() => expect(state.testInstanceEmailSetting).toHaveBeenCalledTimes(1));
    const request = state.testInstanceEmailSetting.mock.calls[0][0];
    expect(request.recipientEmail).toBe("admin@example.com");
    expect(request.email?.smtpHost).toBe("smtp.example.com");
    expect(state.toastAdd).toHaveBeenCalledWith({
      title: "setting.notification.test-email-success:admin@example.com",
      type: "success",
    });
  });
});
