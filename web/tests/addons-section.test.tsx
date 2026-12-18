import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AddonsSection from "@/components/Settings/AddonsSection";
import {
  type InstanceAddon,
  InstanceAddonSchema,
  type ListInstanceAddonsResponse,
  ListInstanceAddonsResponseSchema,
} from "@/types/proto/api/instance_service_pb";

const state = vi.hoisted(() => ({
  listInstanceAddons: vi.fn(),
  updateInstanceAddon: vi.fn(),
  refreshProfile: vi.fn(),
  showErrorToast: vi.fn(),
}));

vi.mock("@/connect", () => ({
  instanceServiceClient: {
    listInstanceAddons: state.listInstanceAddons,
    updateInstanceAddon: state.updateInstanceAddon,
  },
}));

vi.mock("@/contexts/InstanceContext", () => ({
  useInstance: () => ({ refreshProfile: state.refreshProfile, profile: { enabledAddons: [] } }),
}));

vi.mock("@/lib/toast", () => ({
  showErrorToast: state.showErrorToast,
  toast: { add: vi.fn(), close: vi.fn() },
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string) => key,
  translate: (key: string) => key,
}));

const addon = (id: string, fields: MessageInitShape<typeof InstanceAddonSchema> = {}) =>
  create(InstanceAddonSchema, { name: `instance/addons/${id}`, title: id, compiledIn: true, ...fields });

const response = (addons: InstanceAddon[]): ListInstanceAddonsResponse =>
  create(ListInstanceAddonsResponseSchema, { addons, version: "1.0.0", commit: "abcdef1234567890" });

const renderSection = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return render(<AddonsSection />, { wrapper });
};

const rowOf = (titleKey: string) => screen.getByText(titleKey).closest("li") as HTMLElement;

describe("<AddonsSection>", () => {
  beforeEach(() => {
    state.listInstanceAddons.mockReset();
    state.updateInstanceAddon.mockReset();
    state.refreshProfile.mockReset().mockResolvedValue(undefined);
    state.showErrorToast.mockReset();
  });

  it("shows each addon's saved and running state", async () => {
    state.listInstanceAddons.mockResolvedValue(
      response([
        addon("polls", { enabled: true, active: true }),
        addon("reminders", { enabled: true, restartRequired: true }),
        addon("retired", { enabled: true, compiledIn: false, restartRequired: true }),
      ]),
    );
    renderSection();

    const polls = await waitFor(() => rowOf("setting.addons.polls.title"));
    expect(within(polls).getByText("setting.addons.status-active")).toBeTruthy();
    expect(within(polls).getByRole("switch").getAttribute("aria-checked")).toBe("true");
    expect(within(rowOf("setting.addons.reminders.title")).getByText("setting.addons.status-restart")).toBeTruthy();
    const retired = rowOf("retired");
    expect(within(retired).getByText("setting.addons.status-missing")).toBeTruthy();
    expect(within(retired).getByText("setting.addons.missing-hint")).toBeTruthy();
    // The rebuild and restart steps are always on the page.
    expect(screen.getByText("setting.addons.build-title")).toBeTruthy();
    expect(screen.getByText(/go build|scripts\/build\.sh/)).toBeTruthy();
  });

  it("changes a switch only once the server has saved it", async () => {
    state.listInstanceAddons.mockResolvedValue(response([addon("polls")]));
    let resolveUpdate: (value: InstanceAddon) => void = () => {};
    state.updateInstanceAddon.mockReturnValue(new Promise<InstanceAddon>((resolve) => (resolveUpdate = resolve)));
    renderSection();

    const toggle = await waitFor(() => within(rowOf("setting.addons.polls.title")).getByRole("switch"));
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(state.updateInstanceAddon).toHaveBeenCalledWith({
        addon: { name: "instance/addons/polls", enabled: true },
        updateMask: { paths: ["enabled"] },
      }),
    );
    // No optimistic state: the switch stays off and is locked while the request is in flight.
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.getAttribute("aria-disabled") === "true" || toggle.hasAttribute("data-disabled")).toBe(true);

    state.listInstanceAddons.mockResolvedValue(response([addon("polls", { enabled: true, active: true })]));
    resolveUpdate(addon("polls", { enabled: true, active: true }));
    await waitFor(() => expect(within(rowOf("setting.addons.polls.title")).getByRole("switch").getAttribute("aria-checked")).toBe("true"));
    expect(state.refreshProfile).toHaveBeenCalled();
  });

  it("keeps the saved state and reports the error when saving fails", async () => {
    state.listInstanceAddons.mockResolvedValue(response([addon("reminders")]));
    state.updateInstanceAddon.mockRejectedValue(new Error("permission denied"));
    renderSection();

    const toggle = await waitFor(() => within(rowOf("setting.addons.reminders.title")).getByRole("switch"));
    fireEvent.click(toggle);

    await waitFor(() => expect(state.showErrorToast).toHaveBeenCalled());
    expect(within(rowOf("setting.addons.reminders.title")).getByRole("switch").getAttribute("aria-checked")).toBe("false");
    expect(state.refreshProfile).not.toHaveBeenCalled();
  });

  it("offers a retry when the list cannot load", async () => {
    state.listInstanceAddons.mockRejectedValue(new Error("unavailable"));
    renderSection();

    expect(await screen.findByText("setting.addons.load-error")).toBeTruthy();
    state.listInstanceAddons.mockResolvedValue(response([addon("polls")]));
    fireEvent.click(screen.getByText("common.retry"));
    expect(await screen.findByText("setting.addons.polls.title")).toBeTruthy();
  });
});
