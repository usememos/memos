import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useArchiveNotifications } from "@/hooks/useUserQueries";

const clients = vi.hoisted(() => ({ updateUserNotification: vi.fn() }));

vi.mock("@/connect", () => ({ userServiceClient: clients }));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => ({ name: "users/alice" }) }));

const setup = () => {
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return { invalidate, hook: renderHook(() => useArchiveNotifications(), { wrapper }) };
};

describe("useArchiveNotifications", () => {
  beforeEach(() => vi.clearAllMocks());

  it("archives every notification, then reads the list again", async () => {
    clients.updateUserNotification.mockResolvedValue({});
    const { invalidate, hook } = setup();

    await act(() => hook.result.current.mutateAsync(["users/alice/notifications/1", "users/alice/notifications/2"]));

    expect(clients.updateUserNotification).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("waits for the slower requests before it reports a failure and reads the list again", async () => {
    let finishSlow: () => void = () => {};
    clients.updateUserNotification
      .mockRejectedValueOnce(new Error("not found"))
      .mockReturnValueOnce(new Promise<void>((resolve) => (finishSlow = resolve)));
    const { invalidate, hook } = setup();

    let outcome: unknown = "pending";
    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = hook.result.current.mutateAsync(["users/alice/notifications/1", "users/alice/notifications/2"]).then(
        () => {
          outcome = "resolved";
        },
        (error: unknown) => {
          outcome = error;
        },
      );
    });

    // The first request has failed, but the second is still on its way.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(outcome).toBe("pending");
    expect(invalidate).not.toHaveBeenCalled();

    finishSlow();
    await act(() => pending);
    expect(outcome).toEqual(new Error("not found"));
    expect(invalidate).toHaveBeenCalledTimes(1);
  });
});
