import { create } from "@bufbuild/protobuf";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useLocation } from "@/components/MemoEditor/edit/hooks/useLocation";
import { LocationSchema } from "@/types/proto/api/memo_service_pb";

describe("useLocation reset", () => {
  it("returns to the location the memo already has", () => {
    const location = create(LocationSchema, { latitude: 48.85, longitude: 2.35, placeholder: "Home" });
    const { result } = renderHook(() => useLocation(location));

    act(() => result.current.updateCoordinate("lat", "10"));
    act(() => result.current.setPlaceholder("Elsewhere"));
    act(() => result.current.reset());

    expect(result.current.state).toEqual({
      placeholder: "Home",
      position: { lat: 48.85, lng: 2.35 },
      latInput: "48.85",
      lngInput: "2.35",
    });
  });

  it("clears the dialog for a memo without a location", () => {
    const { result } = renderHook(() => useLocation());

    act(() => result.current.handlePositionChange({ lat: 10, lng: 20 }));
    act(() => result.current.reset());

    expect(result.current.state).toEqual({ placeholder: "", position: undefined, latInput: "", lngInput: "" });
  });
});
