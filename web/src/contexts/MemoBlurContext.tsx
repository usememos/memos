import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useLocation } from "react-router-dom";
import { createMemoLookupStore } from "@/hooks/useMemoQueries";
import {
  type BlurOptions,
  type BlurSource,
  type MemoBlur,
  obscured,
  type Reveals,
  resolveMemoBlur,
  toggleReveal,
  visible,
} from "@/lib/memo-blur";
import { blurRules } from "@/lib/tag";
import { useAuth } from "./AuthContext";

interface BlurContext {
  ready: boolean;
  rules: string[];
  reveals: Reveals;
  toggle: (name: string, ancestors: string[]) => void;
  records: ReturnType<typeof createMemoLookupStore>;
}

const MemoBlurContext = createContext<BlurContext | null>(null);
const emptyReveals: Reveals = new Map();

export function MemoBlurProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const { pathname, search } = useLocation();
  const { currentUser, userTagsSetting, isUserSettingsInitialized } = useAuth();
  const rules = useMemo(() => blurRules(userTagsSetting), [userTagsSetting]);
  // Reset synchronously on navigation. Keying the provider would also remount the editor and feed.
  const scope = JSON.stringify([currentUser?.name, pathname, search, rules]);
  const [page, setPage] = useState({ scope, reveals: emptyReveals });
  if (page.scope !== scope) setPage({ scope, reveals: emptyReveals });
  const toggle = useCallback((name: string, ancestors: string[]) => {
    setPage((current) => ({ ...current, reveals: toggleReveal(current.reveals, name, ancestors) }));
  }, []);

  const records = useMemo(() => createMemoLookupStore(client), [client]);
  const value = useMemo(
    () => ({ rules, ready: isUserSettingsInitialized, reveals: page.reveals, toggle, records }),
    [rules, isUserSettingsInitialized, page.reveals, toggle, records],
  );

  return <MemoBlurContext.Provider value={value}>{children}</MemoBlurContext.Provider>;
}

const noRecords = { subscribe: () => () => {}, getSnapshot: () => undefined };
const empty = { states: new Map<string, MemoBlur>(), missing: new Set<string>() };

type Options = BlurOptions & {
  /** Keep offscreen library items covered until they need a lookup. */
  deferred?: boolean;
};

/** Resolve one or many sources in a single render. Fetch only the missing links in their reply chains. */
export function useMemoBlurBatch(sources: readonly (BlurSource | string)[], { thread, item, deferred }: Options = {}) {
  const context = useContext(MemoBlurContext);
  // A complete top-level memo never needs a cache subscription.
  const needsRecords =
    !deferred && context?.ready && context.rules.length && sources.some((source) => typeof source === "string" || source.parent);
  const records = needsRecords ? context.records : noRecords;
  const lookup = useSyncExternalStore(records.subscribe, records.getSnapshot, records.getSnapshot);
  const result = useMemo(() => {
    if (!context || (context.ready && !context.rules.length) || !sources.length) return empty;
    const states = new Map<string, MemoBlur>();
    const missing = new Set<string>();
    const policy = {
      rules: context.rules,
      reveals: context.reveals,
      toggle: context.toggle,
      lookup(name: string) {
        const record = lookup?.(name);
        if (record === undefined) missing.add(name);
        return record;
      },
    };
    const options = { thread, item };
    for (const source of sources) {
      const name = typeof source === "string" ? source : source.name;
      if (!name || states.has(name)) continue;
      states.set(name, context.ready && !deferred ? resolveMemoBlur(source, policy, options) : obscured);
    }
    return { states, missing };
  }, [sources, context, thread, item, lookup, deferred]);

  useEffect(() => {
    for (const name of result.missing) context?.records.load(name);
  }, [context, result.missing]);
  return { states: result.states, pending: result.missing.size > 0 };
}

export function useMemoBlurs(sources: readonly (BlurSource | string)[], options?: Options) {
  return useMemoBlurBatch(sources, options).states;
}

export function useMemoBlur(source: BlurSource | string | undefined, options?: Options): MemoBlur {
  const sources = useMemo(() => (source ? [source] : []), [source]);
  const states = useMemoBlurs(sources, options);
  return states.get(typeof source === "string" ? source : (source?.name ?? "")) ?? visible;
}
