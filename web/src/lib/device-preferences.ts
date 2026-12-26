/**
 * Reading and editing choices kept in this browser only. Nothing here reaches the server, so they differ
 * from account settings (locale, theme, default visibility) that follow the user across
 * devices, and from the Timeline view options, which only shape the feed. A choice that
 * applies wherever memos are shown belongs here, not in a view option.
 */
export interface DevicePreferences {
  /** Render bare links as preview cards wherever a memo is shown. */
  linkPreview: boolean;
  /** Double-clicking an editable memo opens it in the editor. */
  doubleClickEdit: boolean;
  /** Start edits of existing top-level memos in focus mode. */
  editInFocusMode: boolean;
  /** Collapse longer memos in every memo list. A grid layout collapses them regardless. */
  compactMode: boolean;
  /** Let memos use the whole width of the window, in every memo list and on a memo's own page. */
  fullWidth: boolean;
  /** Show comments beside memos in every memo list, and count them in the lists' statistics. */
  includeComments: boolean;
  /**
   * Keep a reading copy in this browser: the account, and the views that were opened, so
   * they show when the server cannot be reached. Turning it off deletes that copy.
   */
  keepOnDevice: boolean;
  /** Resource names of the Spaces whose memos stay off the viewer's own Home. */
  spacesHiddenFromHome: readonly string[];
}

export const DEVICE_PREFERENCES_KEY = "memos-device-preferences";

export const DEFAULT_DEVICE_PREFERENCES: DevicePreferences = {
  linkPreview: true,
  doubleClickEdit: false,
  editInFocusMode: false,
  compactMode: false,
  fullWidth: false,
  includeComments: false,
  keepOnDevice: true,
  spacesHiddenFromHome: [],
};

const readBoolean = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);

const readStrings = (value: unknown, fallback: readonly string[]) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : fallback;

const parse = (raw: string | null): DevicePreferences => {
  if (raw === null) return DEFAULT_DEVICE_PREFERENCES;
  try {
    const data = JSON.parse(raw) as Partial<DevicePreferences>;
    return {
      linkPreview: readBoolean(data.linkPreview, DEFAULT_DEVICE_PREFERENCES.linkPreview),
      doubleClickEdit: readBoolean(data.doubleClickEdit, DEFAULT_DEVICE_PREFERENCES.doubleClickEdit),
      editInFocusMode: readBoolean(data.editInFocusMode, DEFAULT_DEVICE_PREFERENCES.editInFocusMode),
      compactMode: readBoolean(data.compactMode, DEFAULT_DEVICE_PREFERENCES.compactMode),
      fullWidth: readBoolean(data.fullWidth, DEFAULT_DEVICE_PREFERENCES.fullWidth),
      includeComments: readBoolean(data.includeComments, DEFAULT_DEVICE_PREFERENCES.includeComments),
      keepOnDevice: readBoolean(data.keepOnDevice, DEFAULT_DEVICE_PREFERENCES.keepOnDevice),
      spacesHiddenFromHome: readStrings(data.spacesHiddenFromHome, DEFAULT_DEVICE_PREFERENCES.spacesHiddenFromHome),
    };
  } catch (error) {
    console.warn("Failed to load device preferences from localStorage:", error);
    return DEFAULT_DEVICE_PREFERENCES;
  }
};

// The snapshot is re-read from storage on every read but only re-created when the stored text
// changes, so React sees a stable object while nothing moved and picks up writes from other
// tabs or a cleared storage without a reset hook.
let lastRaw: string | null = null;
let snapshot = DEFAULT_DEVICE_PREFERENCES;

/** The preferences as they are now. The object is stable while nothing changed. */
export const getDevicePreferences = (): DevicePreferences => {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(DEVICE_PREFERENCES_KEY);
  } catch {
    raw = null;
  }
  if (raw !== lastRaw) {
    lastRaw = raw;
    snapshot = parse(raw);
  }
  return snapshot;
};

const TIMELINE_VIEW_OPTIONS_KEY = "memos-view-setting";
const FORMER_TIMELINE_VIEW_OPTIONS = ["compactMode", "fullWidth"] as const;

/**
 * Compact mode and full width were Timeline view options before they applied beyond the feed.
 * A choice saved there moves here once: it is copied unless the preference already has a value
 * of its own, and it leaves the Timeline options either way, so an old choice cannot come back
 * after these preferences are cleared.
 */
export function carryOverTimelineChoices(): void {
  try {
    const timeline = JSON.parse(localStorage.getItem(TIMELINE_VIEW_OPTIONS_KEY) ?? "null") as Record<string, unknown> | null;
    if (!timeline || typeof timeline !== "object") return;
    const former = FORMER_TIMELINE_VIEW_OPTIONS.filter((key) => key in timeline);
    if (former.length === 0) return;

    const stored = JSON.parse(localStorage.getItem(DEVICE_PREFERENCES_KEY) ?? "null") as Partial<DevicePreferences> | null;
    const carried: Partial<DevicePreferences> = {};
    for (const key of former) {
      const value = timeline[key];
      if (typeof value === "boolean" && typeof stored?.[key] !== "boolean") carried[key] = value;
      delete timeline[key];
    }
    if (Object.keys(carried).length > 0) localStorage.setItem(DEVICE_PREFERENCES_KEY, JSON.stringify({ ...stored, ...carried }));
    localStorage.setItem(TIMELINE_VIEW_OPTIONS_KEY, JSON.stringify(timeline));
  } catch (error) {
    console.warn("Failed to carry over the saved Timeline choices:", error);
  }
}

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

/** Calls `listener` when the preferences change, in this tab or another. Returns a cleanup. */
export const subscribeDevicePreferences = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

if (typeof window !== "undefined") {
  carryOverTimelineChoices();
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === DEVICE_PREFERENCES_KEY) notify();
  });
}

export function updateDevicePreferences(patch: Partial<DevicePreferences>): void {
  const next = { ...getDevicePreferences(), ...patch };
  try {
    localStorage.setItem(DEVICE_PREFERENCES_KEY, JSON.stringify(next));
  } catch (error) {
    // Keep the choice for this page even when it cannot be persisted.
    console.warn("Failed to persist device preferences:", error);
    snapshot = next;
  }
  notify();
}

/** Keeps a Space's memos off the viewer's own Home, or puts them back. */
export function setSpaceHiddenFromHome(spaceName: string, hidden: boolean): void {
  const others = getDevicePreferences().spacesHiddenFromHome.filter((name) => name !== spaceName);
  updateDevicePreferences({ spacesHiddenFromHome: hidden ? [...others, spaceName] : others });
}
