import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { EditorProvider } from "@/components/MemoEditor/edit/state";
import InsertMenu from "@/components/MemoEditor/edit/Toolbar/InsertMenu";
import type { MapPoint } from "@/components/map/types";
import type { Location } from "@/types/proto/api/memo_service_pb";

vi.mock("@/utils/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/i18n")>()),
  useTranslate: () => (key: string) => key,
}));
vi.mock("@/hooks/useCurrentUser", () => ({ default: () => undefined }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ userGeneralSetting: undefined }) }));

let pickOnMap: (position: MapPoint) => void;
vi.mock("@/components/map/LazyLocationPicker", () => ({
  LazyLocationPicker: ({ onChange }: { onChange: (position: MapPoint) => void }) => {
    pickOnMap = onChange;
    return null;
  },
}));

const kyoto = { latitude: 35.005, longitude: 135.768, placeholder: "Kyoto coffee" } as Location;
const fetchAddress = vi.fn();
const onLocationChange = vi.fn();

const addressFor = (lat: string | null) => new Response(JSON.stringify({ display_name: `Address at ${lat}` }));
const latitudeOf = (url: string) => new URL(url).searchParams.get("lat");

// Short steps, since React renders between act() calls: the debounce, the request and the answer each need a render.
const advance = async (ms: number) => {
  for (let elapsed = 0; elapsed <= ms; elapsed += 100) await act(() => vi.advanceTimersByTimeAsync(elapsed === 0 ? 0 : 100));
};
const nameInput = () => screen.getByRole("textbox", { name: "tooltip.select-location" });
const pick = (lat: number, lng: number) => act(() => pickOnMap({ lat, lng }));

const renderMenu = (location?: Location) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EditorProvider>
        <InsertMenu
          location={location}
          onLocationChange={onLocationChange}
          onInsertImages={vi.fn()}
          onAudioRecorderClick={vi.fn()}
          sourceMode={{ isSourceMode: false, onToggle: vi.fn() }}
        />
      </EditorProvider>
    </QueryClientProvider>,
  );

const openDialog = async () => {
  fireEvent.click(screen.getByRole("button", { name: "common.add" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "editor.insert-menu.add-location" }));
  await advance(0);
};

describe("InsertMenu location name", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fetchAddress.mockImplementation(async (url: string) => addressFor(latitudeOf(url)));
    vi.stubGlobal("fetch", fetchAddress);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("keeps the saved name, without looking its address up", async () => {
    renderMenu(kyoto);
    await advance(3000);
    await openDialog();

    expect(nameInput()).toHaveValue("Kyoto coffee");
    expect(fetchAddress).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "common.confirm" }));
    expect(onLocationChange).toHaveBeenCalledWith(expect.objectContaining(kyoto));
  });

  test("keeps the saved name when the same coordinates are entered again", async () => {
    renderMenu(kyoto);
    await openDialog();
    fireEvent.change(screen.getByRole("spinbutton", { name: "map.latitude" }), { target: { value: "35.0050" } });
    pick(kyoto.latitude, kyoto.longitude);
    await advance(3000);

    expect(nameInput()).toHaveValue("Kyoto coffee");
  });

  test("names a saved location that has no name", async () => {
    renderMenu({ ...kyoto, placeholder: "" });
    await advance(3000);
    await openDialog();

    expect(nameInput()).toHaveValue("Address at 35.005");
  });

  test("names a newly picked point after its address", async () => {
    renderMenu(kyoto);
    await openDialog();
    pick(10, 20);
    await advance(3000);
    expect(nameInput()).toHaveValue("Address at 10");

    fireEvent.change(screen.getByRole("spinbutton", { name: "map.latitude" }), { target: { value: "11" } });
    await advance(3000);
    expect(nameInput()).toHaveValue("Address at 11");
  });

  test("keeps a name typed before the address arrives", async () => {
    let respond: (response: Response) => void = () => {};
    fetchAddress.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
    renderMenu();
    await openDialog();
    pick(10, 20);
    await advance(1500);
    expect(fetchAddress).toHaveBeenCalledOnce();

    fireEvent.change(nameInput(), { target: { value: "Home" } });
    respond(addressFor("10"));
    await advance(3000);

    expect(nameInput()).toHaveValue("Home");
  });

  test("ignores the address of a point that is no longer picked", async () => {
    const respond = new Map<string | null, (response: Response) => void>();
    fetchAddress.mockImplementation((url: string) => new Promise<Response>((resolve) => respond.set(latitudeOf(url), resolve)));
    renderMenu();
    await openDialog();
    pick(10, 20);
    await advance(1500);
    pick(30, 40);
    respond.get("10")?.(addressFor("10"));
    await advance(1500);
    expect(nameInput()).toHaveValue("");

    respond.get("30")?.(addressFor("30"));
    await advance(100);
    expect(nameInput()).toHaveValue("Address at 30");
  });
});
