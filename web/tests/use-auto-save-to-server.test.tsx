import { create } from "@bufbuild/protobuf";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { AUTO_SAVE_DELAY, useAutoSaveToServer } from "@/components/MemoEditor/edit/hooks/useAutoSaveToServer";
import { EditorProvider, useEditorContext } from "@/components/MemoEditor/edit/state";
import { MemoRelationSchema } from "@/types/proto/api/memo_service_pb";

let api: { dispatch: ReturnType<typeof useEditorContext>["dispatch"]; actions: ReturnType<typeof useEditorContext>["actions"] };
let save: Mock<() => Promise<void>>;

function Probe({ enabled }: { enabled: boolean }) {
  const { dispatch, actions } = useEditorContext();
  useAutoSaveToServer({ enabled, save });
  api = { dispatch, actions };
  return null;
}

const renderProbe = (enabled: boolean) =>
  render(
    <EditorProvider>
      <Probe enabled={enabled} />
    </EditorProvider>,
  );

describe("useAutoSaveToServer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    save = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not save on mount", () => {
    renderProbe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it("saves after the debounce when content changes", async () => {
    renderProbe(true);
    act(() => {
      api.dispatch(api.actions.updateContent("hello world"));
    });
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(AUTO_SAVE_DELAY);
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("saves when only the memo relations change", async () => {
    renderProbe(true);
    act(() => {
      api.dispatch(api.actions.setMetadata({ relations: [create(MemoRelationSchema, { relatedMemo: { name: "memos/related" } })] }));
    });
    await act(async () => {
      vi.advanceTimersByTime(AUTO_SAVE_DELAY);
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("saves when only the attachment order changes", async () => {
    renderProbe(true);
    act(() => {
      api.dispatch(api.actions.setAttachmentOrder(["attachments/one"]));
    });
    await act(async () => {
      vi.advanceTimersByTime(AUTO_SAVE_DELAY);
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("does nothing when disabled", async () => {
    renderProbe(false);
    act(() => {
      api.dispatch(api.actions.updateContent("hello world"));
    });
    await act(async () => {
      vi.advanceTimersByTime(AUTO_SAVE_DELAY + 1_000);
    });
    expect(save).not.toHaveBeenCalled();
  });
});
