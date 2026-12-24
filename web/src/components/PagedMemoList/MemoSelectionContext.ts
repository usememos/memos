import { createContext, useContext } from "react";
import type { Memo } from "@/types/proto/api/memo_service_pb";

interface MemoSelection {
  eligible: ReadonlyMap<string, Memo>;
  selecting: boolean;
  toggle: (name: string) => void;
  busy: boolean;
  setEditing: (name: string, editing: boolean) => void;
}

export const MemoSelectionContext = createContext<MemoSelection | null>(null);
export const useMemoSelection = () => useContext(MemoSelectionContext);

// Only the check buttons need to re-render on every toggle.
export const SelectedMemoNamesContext = createContext<ReadonlySet<string> | null>(null);
