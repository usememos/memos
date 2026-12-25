import { create } from "@bufbuild/protobuf";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MemoActionMenu from "@/components/MemoActionMenu";
import { getDevicePreferences, updateDevicePreferences } from "@/hooks/useDevicePreferences";
import { toast } from "@/lib/toast";
import { State } from "@/types/proto/api/common_pb";
import { MemoSchema } from "@/types/proto/api/memo_service_pb";

const state = vi.hoisted(() => ({ action: "hide" as "hide" | "show" | undefined }));

vi.mock("@/lib/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() }, showErrorToast: vi.fn() }));
vi.mock("@/contexts/InstanceContext", () => ({ useInstance: () => ({ profile: { instanceUrl: "" } }) }));
vi.mock("@/contexts/SpaceContext", () => ({
  useSpaceHomeAction: (name?: string) =>
    state.action && name ? { space: { name, title: "Dreams" }, hide: state.action === "hide" } : undefined,
}));
vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string, params?: { space?: string }) => (params?.space ? `${key} ${params.space}` : key),
}));

const HIDE = "memo.hide-space-from-home Dreams";

const openMenu = async (fields: { space?: string }) => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <MemoActionMenu memo={create(MemoSchema, { name: "memos/1", state: State.NORMAL, ...fields })} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "common.more" }));
  await screen.findByRole("menuitem", { name: "common.copy" });
};

describe("Hide a Space from Home in the memo menu", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    state.action = "hide";
  });

  it("hides the whole Space, and Undo puts it back", async () => {
    await openMenu({ space: "spaces/dreams" });
    fireEvent.click(screen.getByRole("menuitem", { name: HIDE }));
    expect(getDevicePreferences().spacesHiddenFromHome).toEqual(["spaces/dreams"]);

    const options = vi.mocked(toast.add).mock.calls[0][0];
    expect(options.title).toBe("memo.space-hidden-from-home Dreams");
    act(() => options.actionProps?.onClick?.({} as never));
    expect(getDevicePreferences().spacesHiddenFromHome).toEqual([]);
    expect(toast.close).toHaveBeenLastCalledWith(options.id);
  });

  it("shows a hidden Space on Home again, and Undo hides it", async () => {
    state.action = "show";
    updateDevicePreferences({ spacesHiddenFromHome: ["spaces/dreams"] });
    await openMenu({ space: "spaces/dreams" });
    fireEvent.click(screen.getByRole("menuitem", { name: "memo.show-space-on-home Dreams" }));
    expect(getDevicePreferences().spacesHiddenFromHome).toEqual([]);

    const options = vi.mocked(toast.add).mock.calls[0][0];
    expect(options.title).toBe("memo.space-shown-on-home Dreams");
    act(() => options.actionProps?.onClick?.({} as never));
    expect(getDevicePreferences().spacesHiddenFromHome).toEqual(["spaces/dreams"]);
  });

  it("is not offered for a memo without a Space", async () => {
    await openMenu({});
    expect(screen.queryByRole("menuitem", { name: /hide-space-from-home/ })).not.toBeInTheDocument();
  });

  it("is not offered where there is nothing to change", async () => {
    state.action = undefined;
    await openMenu({ space: "spaces/dreams" });
    expect(screen.queryByRole("menuitem", { name: HIDE })).not.toBeInTheDocument();
  });
});
