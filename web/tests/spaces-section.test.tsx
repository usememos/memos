import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SpacesSection from "@/components/Settings/SpacesSection";
import { getDevicePreferences, updateDevicePreferences } from "@/hooks/useDevicePreferences";
import type { Space, SpaceInvitation, SpaceMember } from "@/types/proto/api/space_service_pb";

const state = vi.hoisted(() => ({
  viewerName: "users/alice",
  viewerInstanceRole: 3,
  spaces: [] as Space[],
  receivedInvitations: [] as SpaceInvitation[],
  members: [] as SpaceMember[],
  managedInvitations: [] as SpaceInvitation[],
  usersByName: new Map(),
  reorder: vi.fn(),
  acceptInvitation: vi.fn(),
  declineInvitation: vi.fn(),
  updateSpace: vi.fn(),
  deleteSpace: vi.fn(),
  updateMember: vi.fn(),
  deleteMember: vi.fn(),
  deleteInvitation: vi.fn(),
  selectAmbientSpace: vi.fn(),
}));

vi.mock("@/lib/toast", () => ({ toast: { add: vi.fn(), close: vi.fn() }, showErrorToast: vi.fn() }));

vi.mock("@/hooks/useCurrentUser", () => ({
  default: () => ({ name: state.viewerName, role: state.viewerInstanceRole }),
}));

vi.mock("@/hooks/useSpaceQueries", () => ({
  useReorderSpaces: () => ({ mutateAsync: state.reorder, isPending: false }),
  useSpaces: () => ({ data: state.spaces, isError: false, isLoading: false, isSuccess: true }),
  useUserSpaceInvitations: () => ({ data: state.receivedInvitations, isLoading: false }),
  useAcceptSpaceInvitation: () => ({ isPending: false, mutateAsync: state.acceptInvitation }),
  useDeclineSpaceInvitation: () => ({ isPending: false, mutateAsync: state.declineInvitation }),
  useSpaceMembers: () => ({ data: state.members, isError: false, isLoading: false }),
  useSpaceInvitations: () => ({ data: state.managedInvitations, isLoading: false }),
  useUpdateSpace: () => ({ isPending: false, mutateAsync: state.updateSpace }),
  useDeleteSpace: () => ({ isPending: false, mutateAsync: state.deleteSpace }),
  useUpdateSpaceMember: () => ({ isPending: false, mutateAsync: state.updateMember }),
  useDeleteSpaceMember: () => ({ isPending: false, mutateAsync: state.deleteMember }),
  useDeleteSpaceInvitation: () => ({ isPending: false, mutateAsync: state.deleteInvitation }),
}));

vi.mock("@/hooks/useUserQueries", () => ({
  useUsersByUsernames: () => ({ data: state.usersByName }),
}));

vi.mock("@/contexts/SpaceContext", () => ({
  useSpaceContext: () => ({ selectSpace: state.selectAmbientSpace }),
}));

vi.mock("@/components/UserAvatar", () => ({
  default: () => <span aria-hidden data-testid="user-avatar" />,
}));

vi.mock("@/components/CreateSpaceDialog", () => ({
  default: ({ open, onCreated }: { open: boolean; onCreated?: (space: Space) => void }) =>
    open ? (
      <div role="dialog" aria-label="create-space-dialog">
        <button
          type="button"
          onClick={() => {
            const createdSpace: Space = {
              $typeName: "memos.api.Space",
              name: "spaces/created",
              title: "Created",
              description: "",
              currentUserRole: 1,
              memberCount: 1,
            };
            state.spaces = [...state.spaces, createdSpace];
            onCreated?.(createdSpace);
          }}
        >
          complete-create
        </button>
      </div>
    ) : null,
}));

vi.mock("@/components/Settings/InviteSpaceMemberDialog", () => ({
  default: ({ open }: { open: boolean }) => (open ? <div role="dialog">invite-member-dialog</div> : null),
}));

vi.mock("@/components/ConfirmDialog", () => ({
  default: ({
    open,
    title,
    confirmLabel,
    onConfirm,
  }: {
    open: boolean;
    title: ReactNode;
    confirmLabel: string;
    onConfirm: () => void | Promise<void>;
  }) =>
    open ? (
      <div role="dialog">
        <div>{title}</div>
        <button type="button" onClick={() => void onConfirm()}>
          {confirmLabel}
        </button>
      </div>
    ) : null,
}));

vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string, params?: Record<string, string>) => {
    if (params?.space) return `${key} ${params.space}`;
    if (params?.name && params?.id) return `${key} ${params.name} (${params.id})`;
    return key;
  },
}));

const adminSpace: Space = {
  $typeName: "memos.api.Space",
  name: "spaces/product",
  title: "Product",
  description: "Product decisions",
  currentUserRole: 1,
  memberCount: 2,
};

const userSpace: Space = {
  ...adminSpace,
  currentUserRole: 2,
};

const adminMember: SpaceMember = {
  $typeName: "memos.api.SpaceMember",
  name: "spaces/product/members/alice",
  user: "users/alice",
  role: 1,
};

const ordinaryMember: SpaceMember = {
  $typeName: "memos.api.SpaceMember",
  name: "spaces/product/members/bob",
  user: "users/bob",
  role: 2,
};

const receivedInvitation: SpaceInvitation = {
  $typeName: "memos.api.SpaceInvitation",
  name: "spaces/research/invitations/alice",
  invitee: "users/alice",
  role: 2,
  space: {
    $typeName: "memos.api.Space",
    name: "spaces/research",
    title: "Research",
    description: "Research notes",
    currentUserRole: 0,
    memberCount: 0,
  },
};

const pendingInvitation: SpaceInvitation = {
  $typeName: "memos.api.SpaceInvitation",
  name: "spaces/product/invitations/carol",
  invitee: "users/carol",
  role: 2,
  space: adminSpace,
};

const LocationProbe = () => {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}${location.hash}`}</output>;
};

const renderSection = (entry = "/setting#spaces") =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <SpacesSection />
      <LocationProbe />
    </MemoryRouter>,
  );

describe("SpacesSection", () => {
  beforeEach(() => {
    state.spaces = [];
    state.reorder.mockReset().mockResolvedValue(undefined);
    state.viewerInstanceRole = 3;
    state.receivedInvitations = [];
    state.members = [];
    state.managedInvitations = [];
    state.usersByName = new Map();
    state.acceptInvitation.mockReset().mockResolvedValue(undefined);
    state.declineInvitation.mockReset().mockResolvedValue(undefined);
    state.updateSpace.mockReset().mockResolvedValue(undefined);
    state.deleteSpace.mockReset().mockResolvedValue(undefined);
    state.updateMember.mockReset().mockResolvedValue(undefined);
    state.deleteMember.mockReset().mockResolvedValue(undefined);
    state.deleteInvitation.mockReset().mockResolvedValue(undefined);
    state.selectAmbientSpace.mockReset();
  });

  it("separates pending invitations from joined spaces and uses exact invitation resource names", async () => {
    state.spaces = [adminSpace];
    state.receivedInvitations = [receivedInvitation];

    renderSection();

    const invitationsSection = screen.getByRole("heading", { name: "setting.spaces.invitations" }).closest("section");
    const joinedSection = screen.getByRole("heading", { name: "setting.spaces.your-spaces" }).closest("section");
    expect(invitationsSection).not.toBeNull();
    expect(joinedSection).not.toBeNull();
    expect(within(invitationsSection!).getByText("Research")).toBeInTheDocument();
    expect(within(invitationsSection!).queryByText("Product")).not.toBeInTheDocument();
    expect(within(joinedSection!).getByText("Product")).toBeInTheDocument();
    expect(within(joinedSection!).queryByText("Research")).not.toBeInTheDocument();

    fireEvent.click(within(invitationsSection!).getByRole("button", { name: "setting.spaces.accept-invitation Research (research)" }));
    await waitFor(() => expect(state.acceptInvitation).toHaveBeenCalledWith({ name: "spaces/research/invitations/alice" }));

    fireEvent.click(within(invitationsSection!).getByRole("button", { name: "setting.spaces.decline-invitation Research (research)" }));
    await waitFor(() => expect(state.declineInvitation).toHaveBeenCalledWith({ name: "spaces/research/invitations/alice" }));
  });

  it("stages repeated moves for regular members and saves joined Spaces once", async () => {
    state.spaces = [userSpace, { ...userSpace, name: "spaces/other" }, { ...userSpace, title: "Docs", name: "spaces/docs" }];
    state.receivedInvitations = [receivedInvitation];
    renderSection();
    fireEvent.click(screen.getByRole("button", { name: "setting.spaces.reorder" }));
    expect(screen.queryByRole("button", { name: /manage-space/ })).toBeNull();
    expect(screen.getByRole("button", { name: "common.move-up: Product (product)" })).toHaveAttribute("aria-disabled", "true");
    const down = screen.getByRole("button", { name: "common.move-down: Product (product)" });
    expect(down).toHaveFocus();
    fireEvent.click(down);
    fireEvent.click(down);
    expect(down).toHaveFocus();
    expect(down).toHaveAttribute("aria-disabled", "true");
    expect(state.reorder).not.toHaveBeenCalled();
    expect(screen.getByText("Product (product), 3 / 3")).toHaveAttribute("role", "status");
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));
    expect(state.reorder).toHaveBeenCalledExactlyOnceWith(["spaces/other", "spaces/docs", "spaces/product"]);
    await waitFor(() => expect(screen.getByRole("button", { name: "setting.spaces.reorder" })).toHaveFocus());
    expect(screen.getByTestId("location")).toHaveTextContent("/setting#spaces");
  });

  it("discards the draft on Escape or Cancel and leaves navigation intact", () => {
    state.spaces = [adminSpace, { ...userSpace, title: "Docs", name: "spaces/docs" }];
    renderSection();
    for (const useEscape of [true, false]) {
      fireEvent.click(screen.getByRole("button", { name: "setting.spaces.reorder" }));
      const move = screen.getByRole("button", { name: "common.move-down: Product" });
      fireEvent.click(move);
      expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Docs");
      if (useEscape) fireEvent.keyDown(move, { key: "Escape" });
      else fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
      expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Product");
    }
    expect(state.reorder).not.toHaveBeenCalled();
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    fireEvent.click(screen.getByRole("button", { name: "setting.spaces.manage-space Product" }));
    scroll.mockRestore();
    expect(screen.getByTestId("location")).toHaveTextContent("/setting?space=spaces%2Fproduct#spaces");
  });

  it.each([0, 1])("discards the draft when a membership refresh leaves %i joined Spaces", (remaining) => {
    const spaces = [adminSpace, { ...userSpace, title: "Docs", name: "spaces/docs" }];
    state.spaces = spaces;
    const view = () => (
      <MemoryRouter>
        <SpacesSection />
      </MemoryRouter>
    );
    const { rerender } = render(view());
    fireEvent.click(screen.getByRole("button", { name: "setting.spaces.reorder" }));
    fireEvent.click(screen.getByRole("button", { name: "common.move-down: Product" }));

    state.spaces = spaces.slice(0, remaining);
    rerender(view());
    expect(screen.queryByRole("button", { name: "common.save" })).toBeNull();
    expect(screen.queryByRole("button", { name: "common.cancel" })).toBeNull();
    expect(screen.queryByText("Product, 2 / 2")).toBeNull();
    if (remaining) {
      expect(screen.getByRole("button", { name: "setting.spaces.manage-space Product" })).toBeEnabled();
    } else {
      expect(screen.getByText("setting.spaces.no-spaces")).toBeInTheDocument();
    }

    state.spaces = spaces;
    rerender(view());
    expect(screen.getByRole("button", { name: "setting.spaces.reorder" })).toBeEnabled();
    expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Product");
    expect(state.reorder).not.toHaveBeenCalled();
  });

  it("keeps a single Space compact without reordering controls", () => {
    state.spaces = [adminSpace];
    renderSection();
    expect(screen.queryByRole("button", { name: "setting.spaces.reorder" })).toBeNull();
    expect(screen.queryByText(adminSpace.description)).toBeNull();
    expect(screen.queryByTitle("product")).toBeNull();
    expect(screen.getByTitle("setting.spaces.space-admin · setting.spaces.members-count")).toBeInTheDocument();
  });

  it("shows full UIDs only for duplicate Space titles", () => {
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    state.spaces = [
      { ...adminSpace, name: "spaces/product-notes" },
      { ...adminSpace, name: `spaces/${uuid}` },
      { ...adminSpace, name: "spaces/research-space", title: "Research" },
    ];

    renderSection();

    const customIdRow = screen.getByRole("button", { name: "setting.spaces.manage-space Product (product-notes)" });
    const uuidRow = screen.getByRole("button", { name: `setting.spaces.manage-space Product (${uuid})` });
    expect(within(customIdRow).getByTitle("product-notes")).toHaveTextContent("product-notes");
    expect(within(uuidRow).getByTitle(uuid)).toHaveTextContent(uuid);
    expect(screen.queryByTitle("research-space")).toBeNull();
  });

  it("disambiguates matching titles across joined Spaces and invitations", () => {
    state.spaces = [{ ...adminSpace, name: "spaces/joined-product" }];
    state.receivedInvitations = [
      {
        ...receivedInvitation,
        space: { ...receivedInvitation.space!, name: "spaces/invited-product", title: "Product" },
      },
    ];

    renderSection();

    const invitationsSection = screen.getByRole("heading", { name: "setting.spaces.invitations" }).closest("section");
    const joinedSection = screen.getByRole("heading", { name: "setting.spaces.your-spaces" }).closest("section");
    expect(within(invitationsSection!).getByTitle("invited-product")).toHaveTextContent("invited-product");
    expect(within(joinedSection!).getByTitle("joined-product")).toHaveTextContent("joined-product");
  });

  it("saves the icon through the icon update mask", async () => {
    state.spaces = [adminSpace];
    state.members = [adminMember];
    renderSection("/setting?space=spaces%2Fproduct#spaces");
    fireEvent.click(screen.getByRole("button", { name: "space.icon.change" }));
    fireEvent.click(await screen.findByRole("gridcell", { name: "Leaf" }));
    expect(state.updateSpace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "setting.spaces.save-changes" }));
    await waitFor(() =>
      expect(state.updateSpace).toHaveBeenCalledWith({
        space: expect.objectContaining({
          name: adminSpace.name,
          icon: expect.objectContaining({ value: { case: "lucide", value: "leaf" } }),
        }),
        updateMask: ["title", "description", "icon"],
      }),
    );
  });

  it("clears a saved icon with an explicit update mask", async () => {
    state.spaces = [{ ...adminSpace, icon: { $typeName: "memos.api.Space.Icon", value: { case: "emoji", value: "🌱" } } }];
    state.members = [adminMember];
    renderSection("/setting?space=spaces%2Fproduct#spaces");
    fireEvent.click(screen.getByRole("button", { name: "space.icon.change" }));
    fireEvent.click(await screen.findByRole("button", { name: "space.icon.reset" }));
    fireEvent.click(screen.getByRole("button", { name: "setting.spaces.save-changes" }));
    await waitFor(() =>
      expect(state.updateSpace).toHaveBeenCalledWith({
        space: expect.objectContaining({ name: adminSpace.name, icon: undefined }),
        updateMask: ["title", "description", "icon"],
      }),
    );
  });

  it("shows governance controls to Space admins and cancels the exact pending invitation", async () => {
    state.spaces = [adminSpace];
    state.members = [adminMember, ordinaryMember];
    state.managedInvitations = [pendingInvitation];

    renderSection("/setting?space=spaces%2Fproduct#spaces");

    expect(screen.getByText("product", { selector: "code" })).toBeInTheDocument();
    expect(screen.getByLabelText("common.name")).not.toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "setting.spaces.save-changes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "setting.spaces.delete-space" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /setting\.spaces\.members/ }));
    expect(screen.getByRole("button", { name: "setting.spaces.invite-member" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "setting.spaces.remove" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "setting.spaces.pending-invitations" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "setting.spaces.cancel-invitation" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "setting.spaces.cancel-invitation" }));
    await waitFor(() => expect(state.deleteInvitation).toHaveBeenCalledWith({ name: "spaces/product/invitations/carol" }));
  });

  it("wraps a maximum-length Space UID in the destructive confirmation", () => {
    const uid = "a".repeat(36);
    const space = { ...adminSpace, name: `spaces/${uid}` };
    state.spaces = [space];
    state.members = [{ ...adminMember, name: `spaces/${uid}/members/alice` }];

    renderSection(`/setting?space=${encodeURIComponent(space.name)}#spaces`);
    expect(screen.getByTitle(uid)).toHaveClass("break-all");
    expect(screen.getByTitle(uid)).toHaveTextContent(uid);
    fireEvent.click(screen.getByRole("button", { name: "setting.spaces.delete-space" }));

    const title = within(screen.getByRole("dialog")).getByText(`setting.spaces.delete-confirm-title Product (${uid})`);
    expect(title).toHaveClass("[overflow-wrap:anywhere]");
  });

  it("keeps ordinary Space members read-only and hides governance controls", () => {
    // Instance administrators do not implicitly receive Space governance rights.
    state.viewerInstanceRole = 2;
    state.spaces = [userSpace];
    state.members = [{ ...ordinaryMember, name: "spaces/product/members/alice", user: "users/alice" }, adminMember];
    state.managedInvitations = [pendingInvitation];

    renderSection("/setting?space=spaces%2Fproduct#spaces");

    expect(screen.getByLabelText("common.name")).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: "space.icon.change" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "setting.spaces.save-changes" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "setting.spaces.delete-space" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "setting.spaces.leave-space" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /setting\.spaces\.members/ }));
    expect(screen.queryByRole("button", { name: "setting.spaces.invite-member" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "setting.spaces.remove" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "setting.spaces.pending-invitations" })).not.toBeInTheDocument();
  });

  it("lets any member hide one Space from Home on this device", () => {
    localStorage.clear();
    updateDevicePreferences({ spacesHiddenFromHome: ["spaces/other"] });
    state.spaces = [userSpace];
    renderSection("/setting?space=spaces%2Fproduct#spaces");

    const toggle = screen.getByRole("switch", { name: "setting.spaces.hide-from-home" });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(getDevicePreferences().spacesHiddenFromHome).toEqual(["spaces/other", "spaces/product"]);

    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(getDevicePreferences().spacesHiddenFromHome).toEqual(["spaces/other"]);
    expect(state.updateSpace).not.toHaveBeenCalled();
  });

  it("navigates to a newly created Space for management without switching ambient Space", async () => {
    renderSection();

    fireEvent.click(screen.getAllByRole("button", { name: "setting.spaces.create-space" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "complete-create" }));

    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/setting?space=spaces%2Fcreated#spaces"));
    expect(state.selectAmbientSpace).not.toHaveBeenCalled();
  });
});
