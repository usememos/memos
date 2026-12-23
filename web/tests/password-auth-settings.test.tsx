import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import MemberSection from "@/components/Settings/MemberSection";
import MyAccountSection from "@/components/Settings/MyAccountSection";

const generalSetting = vi.hoisted(() => ({ disallowPasswordAuth: false }));
vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ generalSetting }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ currentUser: { name: "users/admin", username: "admin" } }) }));
vi.mock("@/hooks/useNavigateTo", () => ({ default: () => vi.fn() }));
vi.mock("@/hooks/useConfigurationQueries");
vi.mock("@/hooks/useUserQueries", () => ({
  useListUsers: () => ({ data: [] }),
  useDeleteUser: () => ({}),
  useUpdateUser: () => ({}),
  useUserStats: () => ({}),
  useUserUsage: () => ({}),
}));
vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));
vi.mock("@/components/Settings/LinkedIdentitySection", () => ({ default: () => <span>SSO</span> }));

it("closes member creation and keeps profile and SSO actions available when passwords are disabled", async () => {
  const Settings = () => (
    <>
      <MyAccountSection />
      <MemberSection />
    </>
  );
  const { rerender } = render(<Settings />);
  expect(screen.getByRole("button", { name: "setting.account.change-password" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "common.create" }));
  expect(await screen.findByRole("dialog")).toHaveAccessibleName("setting.member.create-user");

  generalSetting.disallowPasswordAuth = true;
  rerender(<Settings />);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.queryByRole("button", { name: "common.create" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "setting.account.change-password" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "common.edit" })).toBeVisible();
  expect(screen.getByText("SSO")).toBeVisible();
});
