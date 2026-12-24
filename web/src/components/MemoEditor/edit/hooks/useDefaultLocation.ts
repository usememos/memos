import { create } from "@bufbuild/protobuf";
import { useEffect, useRef } from "react";
import { reverseGeocode } from "@/components/map/useReverseGeocoding";
import { LocationSchema } from "@/types/proto/api/memo_service_pb";
import { useEditorContext, useEditorSelector } from "../state";

/** A position this recent is reused, so consecutive memos do not each wait for a new fix. */
const MAX_POSITION_AGE_MS = 60_000;

/**
 * Adds the current position to a draft when the user starts writing it. An empty composer
 * asks for nothing. A restored draft keeps the location it had, or none, and a location the
 * user removed does not come back to the same draft.
 */
export const useDefaultLocation = (enabled: boolean) => {
  const { actions, dispatch, getState } = useEditorContext();
  const isEmpty = useEditorSelector((s) => !s.content.trim() && s.localFiles.length === 0 && s.metadata.attachments.length === 0);
  const startsEmptyRef = useRef(isEmpty);

  useEffect(() => {
    if (isEmpty) {
      startsEmptyRef.current = true;
      return;
    }
    if (!enabled || !startsEmptyRef.current) return;
    startsEmptyRef.current = false;
    const isDecided = () => Boolean(getState().metadata.location || getState().locationRemoved);
    if (isDecided() || !navigator.geolocation) return;

    // A save empties the draft, and a late answer must not reach the next one.
    let active = true;
    navigator.geolocation.getCurrentPosition(
      async ({ coords }) => {
        if (!active || isDecided()) return;
        const { latitude, longitude } = coords;
        const location = create(LocationSchema, { latitude, longitude });
        dispatch(actions.setMetadata({ location }));
        // The memo can be saved before the name of the place arrives.
        const placeholder = await reverseGeocode(latitude, longitude);
        if (!active || getState().metadata.location !== location) return;
        dispatch(actions.setMetadata({ location: create(LocationSchema, { latitude, longitude, placeholder }) }));
      },
      (error) => console.error("Geolocation error:", error),
      { maximumAge: MAX_POSITION_AGE_MS },
    );
    return () => {
      active = false;
    };
  }, [actions, dispatch, enabled, getState, isEmpty]);
};
