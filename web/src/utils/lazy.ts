import type { ComponentType } from "react";
import { lazy } from "react";

// What Chrome, Safari and Firefox say when a chunk is missing.
const CHUNK_ERROR_MESSAGES = [
  "Failed to fetch dynamically imported module",
  "Importing a module script failed",
  "error loading dynamically imported module",
];

const reloadOnChunkLoadError = (error: unknown) => {
  const message = error instanceof Error ? error.message : "";
  const isChunkError = CHUNK_ERROR_MESSAGES.some((text) => message.includes(text));
  const reloadKey = "chunk-reload";
  if (isChunkError && !sessionStorage.getItem(reloadKey)) {
    sessionStorage.setItem(reloadKey, "1");
    window.location.reload();
  }
};

export async function loadWithReload<T>(factory: () => Promise<T>): Promise<T> {
  try {
    return await factory();
  } catch (error) {
    reloadOnChunkLoadError(error);
    throw error;
  }
}

// Wrap lazy imports to auto-reload on chunk load failure (e.g., after redeployment).
// biome-ignore lint/suspicious/noExplicitAny: mirrors React.lazy's own constraint
export function lazyWithReload<T extends ComponentType<any>>(factory: () => Promise<{ default: T }>) {
  return lazy(() => loadWithReload(factory));
}
