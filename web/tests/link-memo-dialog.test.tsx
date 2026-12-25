import { create } from "@bufbuild/protobuf";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LinkMemoDialog } from "@/components/MemoMetadata/Relation/LinkMemoDialog";
import { type Memo, MemoSchema } from "@/types/proto/api/memo_service_pb";

vi.mock("@/components/MemoPreview", () => ({
  MemoPreview: ({ content }: { content: string }) => (
    <div>
      <span data-testid="preview">{content}</span>
      <a href="#preview-link">Preview link</a>
    </div>
  ),
}));
vi.mock("@/utils/i18n", () => ({
  findNearestMatchedLanguage: (language: string) => language || "en",
  useTranslate: () => (key: string) => key,
}));

const memo = (name: string, content: string, tags: string[] = []) => create(MemoSchema, { name: `memos/${name}`, content, tags });

const renderDialog = (options: { memos?: Memo[]; isFetching?: boolean; linked?: string[] } = {}) => {
  const onSelectMemo = vi.fn();
  render(
    <LinkMemoDialog
      open
      onOpenChange={vi.fn()}
      searchText=""
      onSearchChange={vi.fn()}
      filteredMemos={options.memos ?? []}
      isFetching={options.isFetching ?? false}
      onSelectMemo={onSelectMemo}
      isAlreadyLinked={(name) => (options.linked ?? []).includes(name)}
    />,
  );
  return onSelectMemo;
};

const rowOf = (content: string) => screen.getByText(content).closest("[role='button']") as HTMLElement;

describe("<LinkMemoDialog>", () => {
  it.each([["Enter"], [" "]])("selects the focused memo with the %j key", (key) => {
    const first = memo("first", "First memo");
    const onSelectMemo = renderDialog({ memos: [first, memo("second", "Second memo")] });
    const row = rowOf("First memo");

    expect(row).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(row, { key });

    expect(onSelectMemo).toHaveBeenCalledExactlyOnceWith(first);
  });

  it("leaves other keys and keys pressed inside the preview alone", () => {
    const onSelectMemo = renderDialog({ memos: [memo("first", "First memo")] });

    fireEvent.keyDown(rowOf("First memo"), { key: "a" });
    fireEvent.keyDown(screen.getByTestId("preview"), { key: "Enter" });

    expect(onSelectMemo).not.toHaveBeenCalled();
  });

  it("leaves a link activated inside the preview alone", () => {
    const onSelectMemo = renderDialog({ memos: [memo("first", "First memo")] });

    // Enter on a focused link reaches the row as a click on that link.
    fireEvent.click(screen.getByRole("link", { name: "Preview link" }));

    expect(onSelectMemo).not.toHaveBeenCalled();
  });

  it("still selects a memo with a click", () => {
    const first = memo("first", "First memo");
    const onSelectMemo = renderDialog({ memos: [first] });

    fireEvent.click(rowOf("First memo"));

    expect(onSelectMemo).toHaveBeenCalledExactlyOnceWith(first);
  });

  it("keeps a memo that is already linked out of the tab order and unselectable", () => {
    const onSelectMemo = renderDialog({ memos: [memo("first", "First memo")], linked: ["memos/first"] });
    const row = rowOf("First memo");

    expect(row).toHaveAttribute("tabindex", "-1");
    expect(row).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(row, { key: "Enter" });
    fireEvent.click(row);

    expect(onSelectMemo).not.toHaveBeenCalled();
  });

  it("names the loading state in the app's language", () => {
    renderDialog({ isFetching: true });

    expect(screen.getByText("editor.blocks.loading")).toBeInTheDocument();
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
  });

  it("says when no memo matches", () => {
    renderDialog();

    expect(screen.getByText("reference.no-memos-found")).toBeInTheDocument();
  });
});
