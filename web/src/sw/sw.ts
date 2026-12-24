/**
 * The service worker: keeps the app itself in the browser so it starts with no network, and
 * keeps the attachment images that were shown. It never stores an API response; what the
 * user last saw is kept by the app, in IndexedDB (see `web/src/lib/offline`).
 *
 * It is hand-written and has no imports, so the build emits it as one classic script at
 * `/sw.js`. `web/vite/service-worker.mts` writes the list of built files into it.
 */

/** Written in by the build: a version that changes with any precached file, and the files. */
declare const __MEMOS_SW_MANIFEST__: { version: string; precache: string[]; onDemandAssets: string[] };

// This file is type-checked with the page's DOM library, which has no service worker
// globals, so the few it uses are described here.
interface ExtendableEventLike extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface FetchEventLike extends ExtendableEventLike {
  request: Request;
  respondWith(response: Promise<Response> | Response): void;
}
interface MessageEventLike extends ExtendableEventLike {
  data: unknown;
}
interface WorkerScope {
  location: Location;
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void>; matchAll(options: { includeUncontrolled: boolean }): Promise<{ id: string }[]> };
  addEventListener(type: "install" | "activate", listener: (event: ExtendableEventLike) => void): void;
  addEventListener(type: "fetch", listener: (event: FetchEventLike) => void): void;
  addEventListener(type: "message", listener: (event: MessageEventLike) => void): void;
}

const worker = self as unknown as WorkerScope;
const manifest = __MEMOS_SW_MANIFEST__;

const SHELL_PREFIX = "memos-shell-";
const SHELL_CACHE = `${SHELL_PREFIX}${manifest.version}`;
/**
 * Attachment images that were shown. The page creates this cache while the reading copy is
 * on and deletes it on sign-out or when the copy is turned off; the worker only fills it
 * while it exists, so the page's switch is the single source of truth.
 */
const IMAGE_CACHE = "memos-images";
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** The most images kept. Beyond it the ones stored first are dropped. */
const IMAGE_MAX_ENTRIES = 400;
/** A refresh answered with one of these means the stored copy must go. */
const GONE_STATUSES = new Set([401, 403, 404, 410]);
const INDEX_URL = "/index.html";

/** Paths the app shell must never answer: they belong to the server. */
const SERVER_PREFIXES = ["/api", "/memos.api", "/file", "/mcp", "/healthz", "/.well-known"];
const SERVER_PATHS = new Set(["/robots.txt", "/sitemap.xml", "/sw.js"]);

const isServerPath = (pathname: string) =>
  SERVER_PATHS.has(pathname) ||
  SERVER_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`) || pathname.startsWith(`${prefix}.`));

/** Match the Go frontend's single-segment legacy profile route, allowing one trailing slash. */
const isLegacyProfilePath = (pathname: string) => /^\/u\/[^/]+\/?$/.test(pathname);

/** Match the Go frontend's SPA navigation routes, including dotted legacy profile names. */
const isSpaNavigationPath = (pathname: string) =>
  !pathname.includes("/.") && (isLegacyProfilePath(pathname) || !pathname.split("/").pop()?.includes("."));

worker.addEventListener("install", (event) => {
  event.waitUntil(installShell());
});

async function installShell() {
  const shells = (await caches.keys()).filter((name) => name.startsWith(SHELL_PREFIX));
  const oldShells = shells.filter((name) => name !== SHELL_CACHE);
  const cache = await caches.open(SHELL_CACHE);
  try {
    const missing = new Set(manifest.precache);
    const reusable = new Set([...manifest.precache, ...manifest.onDemandAssets].filter((url) => /^\/assets\/.+-[\w-]{8}\.\w+$/.test(url)));
    for (const name of oldShells) {
      const previous = await caches.open(name);
      await Promise.all(
        (await previous.keys()).map(async (request) => {
          const path = new URL(request.url).pathname;
          if (!reusable.has(path)) return;
          const response = await previous.match(request);
          if (!response) return;
          await cache.put(path, response);
          reusable.delete(path);
          missing.delete(path);
        }),
      );
    }
    // Copy a previously used renderer or language when its hash still matches. Only
    // missing precache entries (including all fixed-name files) need the network.
    await cache.addAll(Array.from(missing, (url) => new Request(url, { cache: "reload" })));
  } catch (error) {
    // A failed install should release the space it used. A rollback may target a cache
    // still in use by old clients, so only remove a cache created by this installation.
    if (!shells.includes(SHELL_CACHE)) await caches.delete(SHELL_CACHE);
    throw error;
  }
}

worker.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // A tab can keep running the previous bundle after a sibling accepts the update.
      // Remember which clients could still request each retired shell's hashed assets.
      const clients = await worker.clients.matchAll({ includeUncontrolled: true });
      const live = new Set(clients.map((client) => client.id));
      const ownersKey = "/sw.js?retired-shell-clients";
      for (const name of await caches.keys()) {
        if (!name.startsWith(SHELL_PREFIX)) continue;
        const cache = await caches.open(name);
        if (name === SHELL_CACHE) {
          await cache.delete(ownersKey); // A rollback can reactivate a retired shell.
          continue;
        }
        const saved = await cache.match(ownersKey);
        const owners: string[] = saved ? await saved.json() : [...live];
        if (!owners.some((id) => live.has(id))) await caches.delete(name);
        else if (!saved) await cache.put(ownersKey, Response.json(owners));
      }
      await worker.clients.claim();
    })(),
  );
});

worker.addEventListener("message", (event) => {
  const message = event.data as { type?: string; urls?: unknown } | null;
  if (message?.type === "SKIP_WAITING") {
    event.waitUntil(worker.skipWaiting());
  } else if (message?.type === "CACHE_URLS" && Array.isArray(message.urls)) {
    // Files the page loaded before this worker controlled it, such as its language.
    event.waitUntil(cacheShellFiles(message.urls.filter((url): url is string => typeof url === "string")));
  }
});

async function cacheShellFiles(urls: string[]) {
  const cache = await caches.open(SHELL_CACHE);
  for (const url of urls) {
    try {
      const { origin, pathname } = new URL(url, worker.location.origin);
      if (origin !== worker.location.origin || !pathname.startsWith("/assets/")) continue;
      if (await cache.match(pathname)) continue;
      const response = await fetch(pathname);
      if (response.ok) await cache.put(pathname, response);
    } catch {
      // A file that cannot be fetched now is cached the next time it is used.
    }
  }
}

function decodePath(path: string): string | undefined {
  try {
    return decodeURIComponent(path);
  } catch {
    return undefined;
  }
}

worker.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== worker.location.origin) return;

  if (request.mode === "navigate") {
    // Match the Go frontend's SPA routes, including single-segment legacy
    // profile paths with dotted usernames. Static files keep their own
    // responses, and hidden paths and server endpoints are handled by the server.
    const path = decodePath(url.pathname);
    if (path === undefined || isServerPath(path)) return;
    if (isSpaNavigationPath(path)) {
      event.respondWith(serveShell());
      return;
    }
  }
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(serveAsset(event, request, url.pathname));
    return;
  }
  if (url.pathname.startsWith("/file/attachments/")) {
    // Seeking media and checking a drawing before replacing it both require the server.
    if (request.headers.has("range") || request.cache === "no-store" || request.headers.get("Cache-Control") === "no-store") return;
    event.respondWith(serveImage(event, request));
    return;
  }
  if (!isServerPath(url.pathname)) {
    // The few files beside the app at the root: icons and the manifest. The page asks for
    // them with a version in the query, which is not part of what was stored.
    event.respondWith(caches.match(request, { cacheName: SHELL_CACHE, ignoreSearch: true }).then((cached) => cached ?? fetch(request)));
  }
});

/** Every page of the app is the same document; the app decides what to show. */
async function serveShell(): Promise<Response> {
  const cached = await caches.match(INDEX_URL, { cacheName: SHELL_CACHE });
  return cached ?? fetch(INDEX_URL);
}

/** Built files carry a content hash in their name, so a cached one is never stale. */
async function serveAsset(event: FetchEventLike, request: Request, pathname: string): Promise<Response> {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(pathname);
  if (cached) return cached;
  for (const name of await caches.keys()) {
    if (!name.startsWith(SHELL_PREFIX) || name === SHELL_CACHE) continue;
    const previous = await caches.match(pathname, { cacheName: name });
    if (previous) return previous;
  }
  const response = await fetch(request);
  // The worker may be stopped once the response is handed over. The write is tied to the
  // event so it finishes first; a file that cannot be stored is still served.
  if (response.ok) event.waitUntil(cache.put(pathname, response.clone()).catch(() => undefined));
  return response;
}

/**
 * An attachment image: the stored copy at once, refreshed in the background, because an
 * attachment keeps its address when its content is replaced.
 */
async function serveImage(event: FetchEventLike, request: Request): Promise<Response> {
  const cache = await navigator.locks?.request(IMAGE_CACHE, { mode: "shared" }, async () =>
    (await caches.has(IMAGE_CACHE)) ? caches.open(IMAGE_CACHE) : undefined,
  );
  if (!cache) return fetch(request);
  const cached = await cache.match(request.url);
  const refresh = fetch(request).then(async (response) => {
    try {
      if (await isStorableImage(response)) {
        await cache.put(request.url, response.clone());
        // Only a new address adds an entry; refreshing a stored one leaves the count as it was.
        if (!cached) event.waitUntil(trimImages(cache));
      } else if (response.status === 200 || response.type === "opaque" || GONE_STATUSES.has(response.status)) {
        // The current file is ineligible or inaccessible. Retaining the old bytes would hide the replacement.
        await cache.delete(request.url);
      }
    } catch {
      // A full disk, most likely. The image the server sent is shown all the same; it is
      // only not kept.
    }
    return response;
  });
  if (!cached) return refresh;
  event.waitUntil(refresh.catch(() => undefined));
  return cached;
}

/** Keeps the image cache bounded. Keys come back in the order they were first stored. */
async function trimImages(cache: Cache) {
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - IMAGE_MAX_ENTRIES))) await cache.delete(key);
}

/** Only a complete, same-origin image of a modest size. A redirect to external storage is opaque and is left alone. */
async function isStorableImage(response: Response): Promise<boolean> {
  if (response.status !== 200 || response.type !== "basic") return false;
  if (!(response.headers.get("content-type") ?? "").startsWith("image/")) return false;
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > 0) return declared <= IMAGE_MAX_BYTES;
  return (await response.clone().blob()).size <= IMAGE_MAX_BYTES;
}
