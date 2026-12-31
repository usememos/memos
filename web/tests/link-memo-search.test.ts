import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listMemos: vi.fn(),
}));

vi.mock("@/connect", () => ({
  memoServiceClient: { listMemos: mocks.listMemos },
}));

vi.mock("@/hooks/useCurrentUser", () => ({
  default: () => ({ name: "users/alice" }),
}));

import { useLinkMemo } from "@/components/MemoEditor/edit/hooks/useLinkMemo";

const lastFilter = () => mocks.listMemos.mock.calls.at(-1)?.[0]?.filter;

describe("useLinkMemo search filter", () => {
  beforeEach(() => {
    mocks.listMemos.mockResolvedValue({ memos: [] });
  });

  it.each([
    ["meeting", 'parent == null && creator == "users/alice" && content.contains("meeting")'],
    ['say "hi"', 'parent == null && creator == "users/alice" && content.contains("say \\"hi\\"")'],
    ["C:\\", 'parent == null && creator == "users/alice" && content.contains("C:\\\\")'],
  ])("passes %j to the filter as a quoted CEL string", async (searchText, expected) => {
    const { result } = renderHook(() => useLinkMemo({ isOpen: true, existingRelations: [], onAddRelation: vi.fn() }));

    act(() => {
      result.current.setSearchText(searchText);
    });

    await waitFor(() => expect(lastFilter()).toBe(expected));
  });

  it("keeps the newest results when an earlier search answers last", async () => {
    let answerEarlier: (response: unknown) => void = () => {};
    mocks.listMemos.mockImplementation(({ filter }: { filter: string }) =>
      filter.includes('"me"')
        ? new Promise((resolve) => {
            answerEarlier = resolve;
          })
        : Promise.resolve({ memos: [{ name: "memos/meeting" }] }),
    );
    const { result } = renderHook(() => useLinkMemo({ isOpen: true, existingRelations: [], onAddRelation: vi.fn() }));

    act(() => result.current.setSearchText("me"));
    await waitFor(() => expect(lastFilter()).toContain('"me"'));
    act(() => result.current.setSearchText("meeting"));
    await waitFor(() => expect(result.current.filteredMemos.map((memo) => memo.name)).toEqual(["memos/meeting"]));
    await act(async () => answerEarlier({ memos: [{ name: "memos/menu" }] }));

    expect(result.current.filteredMemos.map((memo) => memo.name)).toEqual(["memos/meeting"]);
  });
});
