import type { MapPoint } from "@/components/map/types";

export interface LocationState {
  placeholder: string;
  position?: MapPoint;
  /** The position while it still needs a name: unset once an address or the user has named it. */
  unnamedPosition?: MapPoint;
  latInput: string;
  lngInput: string;
}
