import { create } from "@bufbuild/protobuf";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import MemoSpaceSelector from "@/components/MemoView/components/MemoSpaceSelector";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import { MemoSchema, Visibility } from "@/types/proto/api/memo_service_pb";
import type { User } from "@/types/proto/api/user_service_pb";

const mocks = vi.hoisted(() => ({
  spaces: [] as Array<{ name: string; title: string; icon?: unknown }>,
  isPending: false,
  isError: false,
  refetch: vi.fn(),
  updateMemo: vi.fn(),
  isUpdating: false,
  toastAdd: vi.fn(),
  showErrorToast: vi.fn(),
}));

vi.mock("@/hooks/useSpaceQueries", () => ({
  useSpaces: () => ({
    data: mocks.spaces,
    isPending: mocks.isPending,
    isError: mocks.isError,
    refetch: mocks.refetch,
  }),
}));
vi.mock("@/hooks/useMemoQueries", () => ({
  useUpdateMemo: () => ({ mutateAsync: mocks.updateMemo, isPending: mocks.isUpdating }),
}));
vi.mock("@/hooks/useReachability", () => ({ useReachability: () => "online" }));
vi.mock("@/lib/toast", () => ({ toast: { add: mocks.toastAdd }, showErrorToast: mocks.showErrorToast }));
// Echo interpolation so tests can see which Space a string names.
vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (key: string, options?: { space?: string }) => (options?.space ? `${key}(${options.space})` : key),
}));

// Base UI menus reach for layout/pointer APIs jsdom doesn't implement.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
});

const user = { name: "users/alice" } as User;
const memoOf = (fields: Pick<Partial<Memo>, "space" | "visibility"> = {}) =>
  create(MemoSchema, { name: "memos/1", space: "spaces/work", visibility: Visibility.PRIVATE, ...fields });

const openMenu = async (label = "Work") => {
  fireEvent.click(screen.getByRole("button", { name: label }));
  return screen.findByRole("menu", { name: "memo.batch.move" });
};

const chooseSpace = async (label: string) => {
  await openMenu();
  fireEvent.click(screen.getByRole("menuitemradio", { name: label }));
  await waitFor(() => expect(mocks.updateMemo).toHaveBeenCalled());
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.spaces = [
    { name: "spaces/work", title: "Work", icon: { value: { case: "emoji", value: "💎" } } },
    { name: "spaces/reading", title: "Reading" },
  ];
  mocks.isPending = false;
  mocks.isError = false;
  mocks.updateMemo.mockResolvedValue(memoOf());
});

describe("MemoSpaceSelector", () => {
  it("shows the current Space and moves the memo to another one", async () => {
    render(<MemoSpaceSelector memo={memoOf()} user={user} />);

    expect(screen.getByRole("button", { name: "Work" })).toHaveAttribute("title", "space.current: Work");
    await chooseSpace("Reading");

    expect(mocks.updateMemo).toHaveBeenCalledWith({
      update: { name: "memos/1", space: "spaces/reading" },
      updateMask: ["space"],
    });
    await waitFor(() => expect(mocks.toastAdd).toHaveBeenCalledWith({ title: "memo.moved", type: "success" }));
  });

  it("names the destination Space's audience when moving a Members memo", async () => {
    render(<MemoSpaceSelector memo={memoOf({ visibility: Visibility.SPACE })} user={user} />);
    await chooseSpace("Reading");

    expect(mocks.updateMemo).toHaveBeenCalledWith({
      update: { name: "memos/1", space: "spaces/reading", visibility: Visibility.SPACE },
      updateMask: ["space", "visibility"],
    });
  });

  it("withdraws a Members memo to Private", async () => {
    render(<MemoSpaceSelector memo={memoOf({ visibility: Visibility.SPACE })} user={user} />);
    await openMenu();

    fireEvent.click(screen.getByRole("menuitem", { name: "memo.batch.remove" }));
    await waitFor(() =>
      expect(mocks.updateMemo).toHaveBeenCalledWith({
        update: { name: "memos/1", space: "", visibility: Visibility.PRIVATE },
        updateMask: ["space", "visibility"],
      }),
    );
  });

  it("removes an assigned memo from its Space without changing its audience", async () => {
    render(<MemoSpaceSelector memo={memoOf()} user={user} />);
    await openMenu();

    fireEvent.click(screen.getByRole("menuitem", { name: "memo.batch.remove" }));
    await waitFor(() =>
      expect(mocks.updateMemo).toHaveBeenCalledWith({
        update: { name: "memos/1", space: "" },
        updateMask: ["space"],
      }),
    );
  });

  it("marks the current Space and offers the unassigned state as a named option", async () => {
    render(<MemoSpaceSelector memo={memoOf()} user={user} />);
    await openMenu();

    expect(screen.getByRole("menuitemradio", { name: "Work" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menuitemradio", { name: "Reading" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("menuitem", { name: "memo.batch.remove" })).toBeInTheDocument();
  });

  it("uses the add label and offers no unassigned row for an unplaced memo", async () => {
    render(<MemoSpaceSelector memo={memoOf({ space: "" })} user={user} />);

    await openMenu("space.add-to");
    expect(screen.getByRole("menuitemradio", { name: "Work" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "memo.batch.remove" })).not.toBeInTheDocument();
  });

  it("keeps a Space the user no longer belongs to removable", async () => {
    render(<MemoSpaceSelector memo={memoOf({ space: "spaces/gone" })} user={user} />);

    expect(screen.getByRole("button", { name: "gone" })).toBeInTheDocument();
    await openMenu("gone");
    expect(screen.getByRole("menuitemradio", { name: "gone" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menuitem", { name: "memo.batch.remove" })).toBeInTheDocument();
  });

  it("disambiguates duplicate Space titles", async () => {
    mocks.spaces = [
      { name: "spaces/a", title: "Twin" },
      { name: "spaces/b", title: "Twin" },
    ];
    render(<MemoSpaceSelector memo={memoOf({ space: "spaces/a" })} user={user} />);
    await openMenu("Twin (a)");

    expect(screen.getByRole("menuitemradio", { name: "Twin (a)" })).toBeInTheDocument();
    expect(screen.getByRole("menuitemradio", { name: "Twin (b)" })).toBeInTheDocument();
  });

  it("shows loading and retry states without losing the current Space", async () => {
    mocks.spaces = [];
    mocks.isPending = true;
    const { rerender } = render(<MemoSpaceSelector memo={memoOf()} user={user} />);
    await openMenu("work");

    expect(screen.getByRole("menuitem", { name: "space.loading" })).toHaveAttribute("aria-disabled", "true");

    mocks.isPending = false;
    mocks.isError = true;
    rerender(<MemoSpaceSelector memo={memoOf()} user={user} />);
    fireEvent.click(screen.getByRole("menuitem", { name: /space\.load-error/ }));

    expect(mocks.refetch).toHaveBeenCalled();
    expect(screen.getByRole("menuitemradio", { name: "work" })).toBeInTheDocument();
  });

  it("has no control when there is nowhere to move and the Space list is empty", () => {
    mocks.spaces = [];
    const { container } = render(<MemoSpaceSelector memo={memoOf({ space: "" })} user={user} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("reports a refused move", async () => {
    const error = new Error("denied");
    mocks.updateMemo.mockRejectedValue(error);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      render(<MemoSpaceSelector memo={memoOf()} user={user} />);
      await chooseSpace("Reading");
      await waitFor(() => expect(mocks.showErrorToast).toHaveBeenCalledWith("Move memo: denied"));
      expect(mocks.toastAdd).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });
});
