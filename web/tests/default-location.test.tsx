import { create } from "@bufbuild/protobuf";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAutoSave, useDefaultLocation } from "@/components/MemoEditor/edit/hooks";
import { initialEditorState } from "@/components/MemoEditor/edit/initialState";
import { createInitialState, EditorProvider, type EditorStore, useEditorStore } from "@/components/MemoEditor/edit/state";
import { LocationSchema } from "@/types/proto/api/memo_service_pb";

const { reverseGeocode } = vi.hoisted(() => ({ reverseGeocode: vi.fn() }));
vi.mock("@/components/map/useReverseGeocoding", () => ({ reverseGeocode, useReverseGeocoding: vi.fn() }));

const getCurrentPosition = vi.fn();
let store: EditorStore;

const Draft = ({ enabled }: { enabled: boolean }) => {
  store = useEditorStore();
  useDefaultLocation(enabled);
  return null;
};

const SavedDraft = ({ draftKey }: { draftKey: string }) => {
  store = useEditorStore();
  useAutoSave(draftKey);
  return null;
};

const mount = ({ enabled = true, content = "" } = {}) =>
  render(
    <EditorProvider initialEditorState={{ ...createInitialState(), content }}>
      <Draft enabled={enabled} />
    </EditorProvider>,
  );
const write = (content: string) => act(() => store.dispatch(store.actions.updateContent(content)));
const setLocation = (location: ReturnType<typeof place> | undefined) => act(() => store.dispatch(store.actions.setMetadata({ location })));
const place = (latitude: number, longitude: number, placeholder = "") => create(LocationSchema, { latitude, longitude, placeholder });
/** Answers the nth request for the position. */
const locate = (request: number, latitude: number, longitude: number) =>
  act(async () => {
    // Not awaited: it goes on to look up the name of the place.
    void getCurrentPosition.mock.calls[request][0]({ coords: { latitude, longitude } });
  });
const location = () => store.getState().metadata.location;

beforeEach(() => {
  reverseGeocode.mockReset().mockResolvedValue("Lisbon");
  getCurrentPosition.mockReset();
  Object.defineProperty(navigator, "geolocation", { configurable: true, value: { getCurrentPosition } });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "geolocation");
});

describe("default location of a new memo", () => {
  it("adds the position once the user starts writing", async () => {
    mount();
    expect(getCurrentPosition).not.toHaveBeenCalled();

    write("Coffee");
    write("Coffee by the river");
    expect(getCurrentPosition).toHaveBeenCalledOnce();
    await locate(0, 38.7, -9.1);
    await waitFor(() => expect(location()).toEqual(place(38.7, -9.1, "Lisbon")));
  });

  it("adds the coordinates before the name of the place is known", async () => {
    reverseGeocode.mockReturnValue(new Promise(() => {}));
    mount();
    write("Coffee");
    await locate(0, 38.7, -9.1);
    expect(location()).toEqual(place(38.7, -9.1));
  });

  it("does nothing while the preference is off", () => {
    mount({ enabled: false });
    write("Coffee");
    expect(getCurrentPosition).not.toHaveBeenCalled();
  });

  it("leaves a restored draft as it was", () => {
    mount({ content: "Restored" });
    write("Restored and continued");
    expect(getCurrentPosition).not.toHaveBeenCalled();
  });

  it("keeps a removed location removed", async () => {
    let name = (_: string) => {};
    reverseGeocode.mockReturnValue(new Promise<string>((resolve) => (name = resolve)));
    mount();
    write("Coffee");
    await locate(0, 38.7, -9.1);
    setLocation(undefined);
    await act(async () => name("Lisbon"));
    write("Coffee by the river");
    expect(location()).toBeUndefined();

    write("");
    write("Tea instead");
    expect(getCurrentPosition).toHaveBeenCalledOnce();

    act(() => store.dispatch(store.actions.reset()));
    write("Next memo");
    expect(getCurrentPosition).toHaveBeenCalledTimes(2);
  });

  it.each([
    { removed: true, saved: "Trip notes", requests: 0 },
    { removed: true, saved: "", requests: 0 },
    { removed: false, saved: "Trip notes", requests: 1 },
  ])("asks $requests times after a reload of $saved when the location was removed: $removed", ({ removed, saved, requests }) => {
    const key = `default-location-${removed}-${saved}`;
    const { unmount } = render(
      <EditorProvider initialEditorState={initialEditorState({ draftKey: key })}>
        <SavedDraft draftKey={key} />
      </EditorProvider>,
    );
    if (removed) {
      setLocation(place(41.1, -8.6, "Porto"));
      setLocation(undefined);
    }
    write("Trip notes");
    write(saved);
    unmount();
    getCurrentPosition.mockReset();

    render(
      <EditorProvider initialEditorState={initialEditorState({ draftKey: key })}>
        <Draft enabled />
      </EditorProvider>,
    );
    expect(store.getState().content).toBe(saved);
    write("");
    write("Tea instead");
    expect(getCurrentPosition).toHaveBeenCalledTimes(requests);
  });

  it("adds nothing after the user picked and removed a location while waiting", async () => {
    mount();
    write("Trip notes");
    setLocation(place(41.1, -8.6, "Porto"));
    setLocation(undefined);
    await locate(0, 38.7, -9.1);
    expect(location()).toBeUndefined();
  });

  it("keeps a location the user picked before the position arrived", async () => {
    mount();
    write("Trip notes");
    setLocation(place(41.1, -8.6, "Porto"));
    await locate(0, 38.7, -9.1);
    expect(location()).toEqual(place(41.1, -8.6, "Porto"));
  });

  it("asks again for the next memo and drops an answer meant for the last one", async () => {
    mount();
    write("First");
    act(() => store.dispatch(store.actions.reset()));
    await locate(0, 38.7, -9.1);
    expect(location()).toBeUndefined();

    write("Second");
    expect(getCurrentPosition).toHaveBeenCalledTimes(2);
    await locate(1, 41.1, -8.6);
    await waitFor(() => expect(location()).toEqual(place(41.1, -8.6, "Lisbon")));
  });
});
