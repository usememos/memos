import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { applySpaceOrder, getSpaceOrder, moveSpaceInOrder, setSpaceOrder, useSpaceOrder } from "@/lib/space-order";

describe("space-order", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("applies custom order, appends new spaces, and ignores removed names", () => {
    const spaces = [
      { name: "spaces/alpha", title: "Alpha" },
      { name: "spaces/beta", title: "Beta" },
      { name: "spaces/gamma", title: "Gamma" },
    ];
    expect(applySpaceOrder(spaces, ["spaces/gamma", "spaces/missing", "spaces/alpha", "spaces/gamma"]).map((s) => s.name)).toEqual([
      "spaces/gamma",
      "spaces/alpha",
      "spaces/beta",
    ]);
    expect(applySpaceOrder(spaces, []).map((s) => s.name)).toEqual(["spaces/alpha", "spaces/beta", "spaces/gamma"]);
  });

  it("moves items cleanly within bounds", () => {
    const names = ["spaces/a", "spaces/b", "spaces/c"];
    expect(moveSpaceInOrder(names, 0, 2)).toEqual(["spaces/b", "spaces/c", "spaces/a"]);
    expect(moveSpaceInOrder(names, 2, 0)).toEqual(["spaces/c", "spaces/a", "spaces/b"]);
    expect(moveSpaceInOrder(names, 1, 1)).toEqual(names);
    expect(moveSpaceInOrder(names, -1, 1)).toEqual(names);
    expect(moveSpaceInOrder(names, 0, 5)).toEqual(names);
  });

  it("persists per-user order safely and handles corrupt JSON", () => {
    expect(getSpaceOrder("users/steven")).toEqual([]);
    setSpaceOrder("users/steven", ["spaces/b", "spaces/a", "spaces/b"]);
    expect(getSpaceOrder("users/steven")).toEqual(["spaces/b", "spaces/a"]);
    expect(getSpaceOrder("users/alice")).toEqual([]);

    window.localStorage.setItem("memos-space-order:users/steven", "{not-json");
    expect(getSpaceOrder("users/steven")).toEqual([]);

    window.localStorage.setItem("memos-space-order:users/steven", JSON.stringify([123, "spaces/c"]));
    expect(getSpaceOrder("users/steven")).toEqual(["spaces/c"]);
  });

  it("syncs across hooks and storage events without unstable snapshots", () => {
    const { result, rerender } = renderHook(() => useSpaceOrder("users/steven"));
    const firstSnapshot = result.current[0];
    rerender();
    expect(result.current[0]).toBe(firstSnapshot);

    act(() => {
      result.current[1](["spaces/research", "spaces/product"]);
    });
    expect(result.current[0]).toEqual(["spaces/research", "spaces/product"]);

    act(() => {
      window.localStorage.setItem("memos-space-order:users/steven", JSON.stringify(["spaces/product", "spaces/research"]));
      window.dispatchEvent(new StorageEvent("storage", { key: "memos-space-order:users/steven" }));
    });
    expect(result.current[0]).toEqual(["spaces/product", "spaces/research"]);
  });

  it("returns false and preserves state when storage writes fail", () => {
    expect(setSpaceOrder("users/steven", ["spaces/a", "spaces/b"])).toBe(true);
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    try {
      expect(setSpaceOrder("users/steven", ["spaces/b", "spaces/a"])).toBe(false);
      expect(getSpaceOrder("users/steven")).toEqual(["spaces/a", "spaces/b"]);
    } finally {
      Storage.prototype.setItem = originalSetItem;
    }
  });
});
