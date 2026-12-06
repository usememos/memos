import { useCallback, useSyncExternalStore } from "react";

const STORAGE_KEY_PREFIX = "memos-space-order:";
const EMPTY_ORDER: readonly string[] = [];

const listeners = new Set<() => void>();
const snapshotCache = new Map<string, { raw: string | null; value: readonly string[] }>();

const keyFor = (userName: string): string => `${STORAGE_KEY_PREFIX}${userName}`;

const dedupeNames = (items: readonly unknown[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    if (typeof item === "string" && item.length > 0 && !seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }
  return result;
};

const parseOrder = (raw: string | null): readonly string[] => {
  if (!raw) {
    return EMPTY_ORDER;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return EMPTY_ORDER;
    }
    const deduped = dedupeNames(parsed);
    return deduped.length > 0 ? deduped : EMPTY_ORDER;
  } catch {
    return EMPTY_ORDER;
  }
};

const notify = () => {
  for (const listener of listeners) {
    listener();
  }
};

const handleStorage = (event: StorageEvent) => {
  if (event.key === null || event.key.startsWith(STORAGE_KEY_PREFIX)) {
    notify();
  }
};

/** Orders spaces according to a saved name list, appending new spaces at the end and ignoring deleted ones. */
export function applySpaceOrder<T extends { name: string }>(spaces: readonly T[], order: readonly string[]): T[] {
  if (order.length === 0 || spaces.length < 2) {
    return [...spaces];
  }
  const remaining = new Map(spaces.map((space) => [space.name, space]));
  const ordered: T[] = [];
  for (const name of order) {
    const match = remaining.get(name);
    if (match) {
      ordered.push(match);
      remaining.delete(name);
    }
  }
  for (const space of remaining.values()) {
    ordered.push(space);
  }
  return ordered;
}

/** Moves an entry from `fromIndex` to `toIndex`, returning a new list of names. */
export function moveSpaceInOrder(names: readonly string[], fromIndex: number, toIndex: number): string[] {
  if (fromIndex === toIndex || fromIndex < 0 || fromIndex >= names.length || toIndex < 0 || toIndex >= names.length) {
    return [...names];
  }
  const next = [...names];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function getSpaceOrder(userName?: string): readonly string[] {
  if (!userName || typeof window === "undefined") {
    return EMPTY_ORDER;
  }
  const key = keyFor(userName);
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    return EMPTY_ORDER;
  }
  const cached = snapshotCache.get(key);
  if (cached && cached.raw === raw) {
    return cached.value;
  }
  const value = parseOrder(raw);
  snapshotCache.set(key, { raw, value });
  return value;
}

export function setSpaceOrder(userName: string | undefined, order: readonly string[]): void {
  if (!userName || typeof window === "undefined") {
    return;
  }
  const key = keyFor(userName);
  const deduped = dedupeNames(order);
  const raw = JSON.stringify(deduped);
  try {
    window.localStorage.setItem(key, raw);
  } catch {
    // SHORTCUT(revisit-when: storage quota errors should surface a user toast): keep in-app switcher functional without throwing.
    return;
  }
  snapshotCache.set(key, { raw, value: deduped.length > 0 ? deduped : EMPTY_ORDER });
  notify();
}

export function subscribeSpaceOrder(listener: () => void): () => void {
  if (typeof window !== "undefined" && listeners.size === 0) {
    window.addEventListener("storage", handleStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined" && listeners.size === 0) {
      window.removeEventListener("storage", handleStorage);
    }
  };
}

export function useSpaceOrder(userName?: string): readonly [readonly string[], (order: readonly string[]) => void] {
  const getSnapshot = useCallback(() => getSpaceOrder(userName), [userName]);
  const order = useSyncExternalStore(subscribeSpaceOrder, getSnapshot, () => EMPTY_ORDER);
  const update = useCallback((next: readonly string[]) => setSpaceOrder(userName, next), [userName]);
  return [order, update];
}
