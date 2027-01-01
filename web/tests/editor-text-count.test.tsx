import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TextCount } from "@/components/MemoEditor/edit/components/TextCount";
import { createInitialState, EditorProvider, useEditorContext } from "@/components/MemoEditor/edit/state";

vi.mock("@/i18n", () => ({ default: { language: "en" } }));
vi.mock("@/utils/i18n", () => ({
  useTranslate: () => (_key: string, values: { words: string; characters: string }) => `${values.words} / ${values.characters}`,
}));

let setContent: (content: string) => void;

const Harness = () => {
  const { actions, dispatch } = useEditorContext();
  setContent = (content) => dispatch(actions.updateContent(content));
  return <TextCount />;
};

describe("TextCount", () => {
  it("follows the draft and hides while it has no text", () => {
    const { container } = render(
      <EditorProvider initialEditorState={createInitialState()}>
        <Harness />
      </EditorProvider>,
    );
    expect(container).toBeEmptyDOMElement();

    act(() => setContent("**Hello** world"));
    expect(screen.getByText("2 / 11")).toBeInTheDocument();

    act(() => setContent(""));
    expect(container).toBeEmptyDOMElement();
  });
});
