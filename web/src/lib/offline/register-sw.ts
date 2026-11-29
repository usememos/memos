// Set once the user accepts an update, so the page reloads when the new worker takes over
// and at no other time. A first install also changes the controller, and must not reload.
let applying = false;
// Whether a new version of the app waits for a reload, and the worker that holds it while
// it still waits. The status row reads this and offers the reload; nothing is switched
// until the user asks, because a reload would interrupt an open editor.
let updateReady = false;
let waitingWorker: ServiceWorker | undefined;
const listeners = new Set<() => void>();

export const isUpdateReady = (): boolean => updateReady;

export function subscribeUpdateReady(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Notes that a new version is ready. `waiting` is the new worker while it waits; without
 * it, another tab has already switched to the new version, and reloading is all that is
 * left for this one.
 */
function offerUpdate(waiting?: ServiceWorker) {
  if (waiting) waitingWorker = waiting;
  if (updateReady) return;
  updateReady = true;
  for (const listener of listeners) listener();
}

/** Switches this page to the new version. Called only when the user asks for it. */
export function applyUpdate() {
  // Still waiting: ask it to take over, and reload once it has. A worker that another tab
  // has put in charge since would not answer, so the page reloads at once.
  if (waitingWorker?.state === "installed") {
    applying = true;
    waitingWorker.postMessage({ type: "SKIP_WAITING" });
  } else {
    window.location.reload();
  }
}

async function register() {
  try {
    // The worker script is always fetched from the server, never from the HTTP cache.
    const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });

    // A page that is already controlled and finds a second worker installed is looking at an update.
    if (registration.waiting && navigator.serviceWorker.controller) offerUpdate(registration.waiting);
    registration.addEventListener("updatefound", () => {
      const installing = registration.installing;
      installing?.addEventListener("statechange", () => {
        if (installing.state === "installed" && navigator.serviceWorker.controller) offerUpdate(installing);
      });
    });
    // A page that had no worker gets one on its first install, which is no update.
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (applying) window.location.reload();
      // Another tab accepted the update. This page still runs the old version, whose files
      // the new worker no longer keeps, so it is offered the reload too; it is never forced,
      // because an editor may be open here.
      else if (hadController) offerUpdate();
    });

    // Files loaded before the worker controlled this page, such as its language, are not in
    // its cache yet. Hand them over so the next start does not need the network for them.
    const ready = await navigator.serviceWorker.ready;
    ready.active?.postMessage({
      type: "CACHE_URLS",
      urls: performance.getEntriesByType("resource").map((entry) => entry.name),
    });

    // A long-lived tab looks for a new version whenever it is shown again.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void registration.update().catch(() => undefined);
    });
  } catch (error) {
    console.warn("Service worker registration failed:", error);
  }
}

/**
 * Registers the service worker that lets the app start with no network. Only in a
 * production build, and only where a browser allows one: HTTPS or localhost. Elsewhere the
 * app works as it always has, online.
 */
export function registerServiceWorker() {
  if (!import.meta.env.PROD) return;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !window.isSecureContext) return;
  if (document.readyState === "complete") {
    void register();
  } else {
    window.addEventListener("load", () => void register(), { once: true });
  }
}
