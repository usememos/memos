import { createContext, useContext } from "react";

interface MemoSelection {
  eligible: ReadonlySet<string>;
  selecting: boolean;
  toggle: (name: string) => void;
  busy: boolean;
  setEditing: (name: string, editing: boolean) => void;
}

export const MemoSelectionContext = createContext<MemoSelection | null>(null);
export const useMemoSelection = () => useContext(MemoSelectionContext);

// Only the check buttons need to re-render on every toggle.
export const SelectedMemoNamesContext = createContext<ReadonlySet<string> | null>(null);
