import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { type BrowserContext, expect, type Page, type Response, test } from "@playwright/test";
import { API_PORT, PLAIN_HTTP_HOST, WEB_PORT } from "./playwright.config";

/**
 * One browser profile through the whole file, in order: the service worker, the database
 * and the session built up by one test are what the next one starts from, as in real use.
 * Each test names the acceptance criterion of `docs/design/offline-mode.md` it holds.
 */
test.describe.configure({ mode: "serial" });

const USERNAME = "offline";
// A throwaway password for the throwaway instance this suite starts.
const PASSWORD = "offline-suite-Password-1";
const SW_FILE = resolve(__dirname, "../../dist/sw.js");
const SERVER_REQUESTS = /\/(memos\.api\.|api\/|file\/|healthz)/;

let context: BrowserContext;
let page: Page;

const composer = (target: Page = page) => target.locator(".memo-editor-root[contenteditable='true']").first();
const card = (text: string, target: Page = page) => target.locator("article", { hasText: text });
const accountRow = (target: Page = page) => target.locator("aside footer button[aria-label^='Account']").first();
/** The status row that says the app is offline. */
const offlineStatus = (target: Page = page) => target.locator("aside [data-sync-status='offline']");
/** The marks on a memo that is saved only on this device: waiting to sync, or not accepted. */
const WAITING = "[data-sync-state='waiting']";
const FAILED = "[data-sync-state='failed']";
const naturalWidth = (element: HTMLImageElement) => element.naturalWidth;
/** The sidebar row that says the app was updated and reloads it when pressed. */
const updateNotice = (target: Page = page) => target.locator("aside [data-app-update]");

async function writeMemo(text: string, target: Page = page) {
  await composer(target).click();
  await target.keyboard.type(text);
  await target.getByRole("button", { name: "Save", exact: true }).first().click();
}

async function signIn(target: Page) {
  await target.getByRole("textbox", { name: "Username" }).fill(USERNAME);
  await target.getByRole("textbox", { name: "Password" }).fill(PASSWORD);
  await target.locator("button[type='submit']").click();
  await expect(composer(target)).toBeVisible();
  await dismissGuide(target);
}

/** The welcome guide opens over the timeline, a moment after it, until it has been dismissed in this browser. */
async function dismissGuide(target: Page) {
  const guide = target.getByRole("dialog");
  await guide.waitFor({ state: "visible", timeout: 3_000 }).catch(() => undefined);
  await expect(async () => {
    if (await guide.isVisible()) await target.keyboard.press("Escape");
    await expect(guide).toHaveCount(0, { timeout: 1_500 });
  }).toPass({ timeout: 15_000 });
}

interface ServerMemo {
  name: string;
  content: string;
  attachments: Array<{ name: string }>;
}

/** Memos on the server whose content contains `text`, read through the API. */
async function serverMemos(text: string, target: Page = page): Promise<ServerMemo[]> {
  return target.evaluate(async (needle) => {
    const token = localStorage.getItem("memos_access_token");
    const response = await fetch("/api/memos?pageSize=200", { headers: { authorization: `Bearer ${token}` } });
    const body = (await response.json()) as { memos?: Array<{ name: string; content: string; attachments?: Array<{ name: string }> }> };
    return (body.memos ?? [])
      .filter((memo) => memo.content.includes(needle))
      .map((memo) => ({ name: memo.name, content: memo.content, attachments: memo.attachments ?? [] }));
  }, text);
}

/** How many memos of each state wait in the outbox, read from the browser's database. */
async function outbox(target: Page = page): Promise<{ queued: number; rejected: number }> {
  return target.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((done, fail) => {
      const request = indexedDB.open("memos-offline");
      request.onsuccess = () => done(request.result);
      request.onerror = () => fail(request.error);
    });
    const records = await new Promise<Array<{ state: string }>>((done) => {
      const request = database.transaction("outbox").objectStore("outbox").getAll();
      request.onsuccess = () => done(request.result);
    });
    database.close();
    return {
      queued: records.filter((record) => record.state === "queued").length,
      rejected: records.filter((record) => record.state === "rejected").length,
    };
  });
}

/** Waits until nothing in the outbox is waiting to be sent. Refused memos may remain. */
const expectAllSent = (rejected = 0, target: Page = page) =>
  expect.poll(() => outbox(target), { timeout: 30_000 }).toEqual({ queued: 0, rejected });

/**
 * Everything the reading copy holds: how much, and all of it as text to search. `bigint`
 * tells whether a kept memo still has its 64-bit time, which JSON would have lost.
 */
async function readingCopy(): Promise<{
  views: number;
  snapshots: number;
  images: boolean;
  keys: string[];
  text: string;
  bigint: boolean;
}> {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((done, fail) => {
      const request = indexedDB.open("memos-offline");
      request.onsuccess = () => done(request.result);
      request.onerror = () => fail(request.error);
    });
    const all = (store: string) =>
      new Promise<Array<{ key?: unknown[]; data?: unknown; value?: unknown }>>((done) => {
        const request = database.transaction(store).objectStore(store).getAll();
        request.onsuccess = () => done(request.result);
      });
    const views = await all("views");
    const snapshots = await all("snapshots");
    database.close();
    let bigint = false;
    const text = JSON.stringify([views, snapshots], (key, value) => {
      if (typeof value !== "bigint") return value;
      if (key === "seconds") bigint = true;
      return `${value}n`;
    });
    return {
      views: views.length,
      snapshots: snapshots.length,
      images: await caches.has("memos-images"),
      keys: views.map((view) => JSON.stringify(view.key)),
      text,
      bigint,
    };
  });
}

const kept = async () => {
  const { views, snapshots, images } = await readingCopy();
  return { views, snapshots, images };
};

/** Resolves once the service worker controls the page and holds the app's document. */
async function waitForShell() {
  await page.waitForFunction(async () => {
    if (!navigator.serviceWorker.controller) return false;
    const names = await caches.keys();
    const shell = names.find((name) => name.startsWith("memos-shell-"));
    return shell ? Boolean(await (await caches.open(shell)).match("/index.html")) : false;
  });
}

/** Cuts the app off from the server while the browser still reports itself online. */
async function stopServer(target: BrowserContext = context) {
  await target.route(SERVER_REQUESTS, (route) => route.abort("connectionrefused"));
}

async function startServer(target: BrowserContext = context) {
  await target.unrouteAll({ behavior: "ignoreErrors" });
}

/** A small PNG of one colour, as bytes, made by the page. */
async function png(width: number, height: number, colour: string): Promise<Buffer> {
  const bytes = await page.evaluate(
    async ({ width, height, colour }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context2d = canvas.getContext("2d");
      if (!context2d) throw new Error("no canvas");
      context2d.fillStyle = colour;
      context2d.fillRect(0, 0, width, height);
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
      return Array.from(new Uint8Array(await (blob as Blob).arrayBuffer()));
    },
    { width, height, colour },
  );
  return Buffer.from(bytes);
}

async function openEdit(text: string) {
  await card(text).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const editor = card(text).locator(".memo-editor-root[contenteditable='true']");
  await expect(editor).toBeVisible();
  return editor;
}

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext();
  page = await context.newPage();
});

test.afterAll(async () => {
  await context.close();
});

test("signs up, and the app installs itself for use with no network", async () => {
  await page.goto("/");
  await signIn(page);

  // Online, a new memo behaves as before: it is on the server at once.
  await writeMemo("Written online, first");
  await expect(card("Written online, first")).toBeVisible();
  await expectAllSent();
  await expect(card("Written online, first").locator(WAITING)).toHaveCount(0);
  expect(await serverMemos("Written online, first")).toHaveLength(1);

  await waitForShell();

  // Check the emitted manifest and the responses stored by the installed worker.
  const manifest = readFileSync(SW_FILE, "utf8").match(/"precache":(\[[^\]]+\])/);
  expect(manifest).toBeTruthy();
  const precache: string[] = JSON.parse(manifest![1]);
  const bytes = precache.reduce((sum, url) => sum + statSync(resolve(SW_FILE, "..", url.slice(1))).size, 0);
  expect(bytes).toBeLessThan(4.25 * 1024 * 1024);
  expect(precache).toContain("/index.html");
  expect(precache.some((url) => url.endsWith(".css"))).toBe(true);
  expect(precache.some((url) => url.includes("/KaTeX_"))).toBe(false);
  const missing = await page.evaluate(async (urls) => {
    const shell = (await caches.keys()).find((name) => name.startsWith("memos-shell-")) as string;
    const cache = await caches.open(shell);
    const absent: string[] = [];
    for (const url of urls) if (!(await cache.match(url))) absent.push(url);
    return absent;
  }, precache);
  expect(missing).toEqual([]);
});

test("removes a deleted memo from previously opened offline views", async () => {
  const text = "Memo deleted after opening its detail";
  await writeMemo(text);
  await expectAllSent();
  const [{ name }] = await serverMemos(text);
  await page.goto(`/${name}`);
  await expect(page.locator("main").getByText(text).first()).toBeVisible();
  await expect.poll(async () => (await readingCopy()).keys).toContain(JSON.stringify(["memos", "detail", name]));
  await page.goto("/");
  await card(text).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect.poll(() => serverMemos(text)).toHaveLength(0);
  await expect.poll(async () => (await readingCopy()).text).not.toContain(text);
  await context.setOffline(true);
  try {
    await page.goto(`/${name}`);
    await expect(accountRow()).toBeVisible();
    await expect(page.locator("main")).not.toContainText(text);
  } finally {
    await context.setOffline(false);
    await page.goto("/");
  }
});

test("starts with no network and shows the timeline and a memo opened earlier", async () => {
  // Open the memo's own page once, so it is among what was seen.
  const [{ name }] = await serverMemos("Written online, first");
  await page.goto(`/${name}`);
  await expect(page.locator("main").getByText("Written online, first").first()).toBeVisible();
  // The page is kept a moment after it is drawn. Leaving it at once, as only a script does,
  // would cut that write short, so the test waits until the copy has it.
  await expect.poll(async () => (await readingCopy()).keys.some((key) => key.startsWith('["memos","detail"'))).toBe(true);
  await page.goto("/");
  await expect(card("Written online, first")).toBeVisible();
  await expect.poll(async () => (await readingCopy()).keys.some((key) => key.startsWith('["memos","list"'))).toBe(true);

  const copy = await readingCopy();
  // A memo comes back from the browser's database with its 64-bit fields, not as JSON.
  expect(copy.bigint).toBe(true);
  expect(copy.text).toContain("Written online, first");
  // Nothing an administrator alone sees is kept, although this user is the administrator,
  // and neither is anything that grants access.
  const token = await page.evaluate(() => localStorage.getItem("memos_access_token"));
  expect(token).toBeTruthy();
  expect(copy.text).not.toContain(token as string);
  expect(copy.text).not.toMatch(/webhook/i);
  expect(copy.text).not.toMatch(/accessToken|refreshToken|passwordHash|personalAccessToken/i);
  expect(copy.keys.every((key) => /^\["(memos|users|spaces|attachments)"/.test(key))).toBe(true);
  const settingNames = [...copy.text.matchAll(/"name":"(instance\/settings\/[^"]+)"/g)].map((match) => match[1]);
  expect(settingNames.every((setting) => setting.endsWith("/GENERAL"))).toBe(true);

  await context.setOffline(true);
  await page.reload();

  // The app itself comes from the service worker, the user and the timeline from the reading copy.
  await expect(composer()).toBeVisible();
  await expect(card("Written online, first")).toBeVisible();
  await expect(offlineStatus()).toBeVisible();
  await expect(offlineStatus()).toHaveText("Offline");
  // The timeline says how fresh it is.
  await expect(page.locator("[data-list-freshness]")).toContainText("Showing memos as of");
  await expect(page.getByText("Can't reach Memos")).toHaveCount(0);

  await page.goto(`/${name}`);
  await expect(page.locator("main").getByText("Written online, first").first()).toBeVisible();
  await page.goto("/");
  await expect(card("Written online, first")).toBeVisible();
});

test("says so when a view was never opened on this device", async () => {
  // A filtered view that was not loaded before: nothing is kept for it.
  await page.goto("/?filter=tagSearch:never-opened");
  await expect(page.getByText("Not available offline")).toBeVisible();
  await expect(page.locator("article")).toHaveCount(0);
  await page.goto("/");
  await expect(card("Written online, first")).toBeVisible();
});

test("keeps a memo written with no network, through a reload, and creates it exactly once", async () => {
  await writeMemo("Written offline");
  await expect(card("Written offline").locator(WAITING)).toBeVisible();

  await page.reload();
  await expect(card("Written offline").locator(WAITING)).toBeVisible();

  expect(await outbox()).toEqual({ queued: 1, rejected: 0 });
  await expect(offlineStatus()).toHaveText("Offline1 waiting to sync");
  // The mark is an icon; its words open on hover, focus or tap.
  await card("Written offline").locator(WAITING).click();
  await expect(page.getByText("It syncs when you're back online.")).toBeVisible();
  await page.keyboard.press("Escape");
  await context.setOffline(false);
  await expectAllSent();
  // The loop is closed in words, once.
  await expect(page.getByText("Back online. 1 synced.")).toBeVisible();
  await expect(card("Written offline")).toBeVisible();
  await expect(card("Written offline").locator(WAITING)).toHaveCount(0);
  await expect(offlineStatus()).toHaveCount(0);
  expect(await serverMemos("Written offline")).toHaveLength(1);
});

test("treats a server that does not answer as unreachable even while the browser reports online", async () => {
  await stopServer();
  expect(await page.evaluate(() => navigator.onLine)).toBe(true);

  await writeMemo("Written while the server was down");
  await expect(card("Written while the server was down").locator(WAITING)).toBeVisible();
  await expect(offlineStatus()).toBeVisible();

  expect(await outbox()).toEqual({ queued: 1, rejected: 0 });
  await startServer();
  await expectAllSent();
  await expect(card("Written while the server was down").locator(WAITING)).toHaveCount(0);
  expect(await serverMemos("Written while the server was down")).toHaveLength(1);
});

test("refreshes a view shown from the kept copy as soon as the server answers again", async () => {
  await stopServer();
  await page.reload();
  // Started with no server: the timeline is the one kept from before.
  await expect(card("Written online, first")).toBeVisible();
  await expect(offlineStatus()).toBeVisible();

  // Meanwhile a memo is written on another device, straight to the server.
  const token = await page.evaluate(() => localStorage.getItem("memos_access_token"));
  const created = await fetch(`http://localhost:${API_PORT}/api/memos`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ content: "Written on another device", visibility: "PRIVATE" }),
  });
  expect(created.status).toBe(200);
  await expect(card("Written on another device")).toHaveCount(0);

  // The server answers again, and the restored view fetches what it missed, with no reload.
  let loads = 0;
  const counted = () => loads++;
  page.on("load", counted);
  await startServer();
  await expect(card("Written on another device")).toBeVisible({ timeout: 60_000 });
  page.off("load", counted);
  expect(loads).toBe(0);
});

test("drops a memo from the kept views once the server no longer returns it", async () => {
  await writeMemo("Removed on another device");
  await expectAllSent();
  await expect(card("Removed on another device")).toBeVisible();
  await page.reload();
  await expect(card("Removed on another device")).toBeVisible();
  await expect.poll(async () => (await readingCopy()).text.includes("Removed on another device")).toBe(true);

  // Deleted elsewhere: this browser only learns of it from its next refresh.
  const [{ name }] = await serverMemos("Removed on another device");
  const status = await page.evaluate(async (memo) => {
    const token = localStorage.getItem("memos_access_token");
    return (await fetch(`/api/${memo}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } })).status;
  }, name);
  expect(status).toBe(200);
  await page.reload();
  await expect(card("Written online, first")).toBeVisible();
  await expect(card("Removed on another device")).toHaveCount(0);
  await expect.poll(async () => (await readingCopy()).text.includes("Removed on another device")).toBe(false);

  await context.setOffline(true);
  await page.reload();
  await expect(card("Written online, first")).toBeVisible();
  await expect(card("Removed on another device")).toHaveCount(0);
  await context.setOffline(false);
  await expect(offlineStatus()).toHaveCount(0, { timeout: 30_000 });
});

test("turning the device switch off deletes the kept copy and keeps unsent memos; a start with no server then waits, signed in", async () => {
  await stopServer();
  await writeMemo("Unsent when the switch went off");
  await expect(card("Unsent when the switch went off").locator(WAITING)).toBeVisible();

  await page.goto("/setting#preference");
  const keep = page.getByRole("switch", { name: "Offline reading" });
  await expect(keep).toBeChecked();
  // The page loads what it can and says nothing about the rest: the status row already says
  // the app is offline, and the browser's own words for it are not shown.
  await expect(offlineStatus()).toBeVisible();
  await expect(page.getByText("Failed to fetch")).toHaveCount(0);
  // Pause the worker after it finds the cache but before it can open it.
  const worker = context.serviceWorkers()[0];
  const gate = await worker.evaluateHandle(() => {
    const has = caches.has.bind(caches);
    const checked = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    caches.has = async (name) => {
      const exists = await has(name);
      if (name === "memos-images") {
        caches.has = has;
        checked.resolve();
        await resume.promise;
      }
      return exists;
    };
    return { checked: checked.promise, resume: resume.resolve };
  });
  const imageUrl = "/file/attachments/clearing/image.png";
  await context.route("**" + imageUrl, (route) => route.fulfill({ contentType: "image/png", body: Buffer.alloc(64) }));
  const image = page.evaluate(async (url) => (await fetch(url)).status, imageUrl);
  try {
    await gate.evaluate((gate) => gate.checked);
    await keep.click();
    await page.waitForFunction(async () => {
      const locks = await navigator.locks.query();
      return locks.pending?.some((lock) => lock.name === "memos-images") || !(await caches.has("memos-images"));
    });
  } finally {
    await gate.evaluate((gate) => gate.resume());
    await gate.dispose();
  }
  expect(await image).toBe(200);
  await expect(keep).not.toBeChecked();
  await expect.poll(kept).toEqual({ views: 0, snapshots: 0, images: false });
  expect(await outbox()).toEqual({ queued: 1, rejected: 0 });

  // Nothing is kept to start from now, and the server gives no answer: the app waits.
  await page.goto("/");
  await expect(page.getByText("Can't reach Memos")).toBeVisible();
  // It has not signed anyone out: the session is still there.
  expect(await page.evaluate(() => localStorage.getItem("memos_access_token"))).toBeTruthy();
  expect(await kept()).toEqual({ views: 0, snapshots: 0, images: false });

  // The server answers again, and the app comes back by itself, with no reload.
  let loads = 0;
  page.on("load", () => loads++);
  await startServer();
  await expect(composer()).toBeVisible({ timeout: 60_000 });
  await expectAllSent();
  expect(loads).toBe(0);
  expect(await serverMemos("Unsent when the switch went off")).toHaveLength(1);

  // Back on for the rest of the suite.
  await page.goto("/setting#preference");
  await page.getByRole("switch", { name: "Offline reading" }).click();
  await expect(page.getByRole("switch", { name: "Offline reading" })).toBeChecked();
  // The account and the instance are kept from this moment, not from the next start.
  await expect.poll(async () => (await kept()).snapshots).toBe(2);
  await page.goto("/");
  await expect(card("Written online, first")).toBeVisible();
  await expect.poll(async () => (await kept()).snapshots).toBeGreaterThan(0);
  await expect.poll(async () => (await kept()).images).toBe(true);
});

test("does not duplicate a memo when the reply to its creation is lost", async () => {
  let dropped = false;
  await context.route(/MemoService\/CreateMemo/, async (route) => {
    if (dropped) return route.continue();
    dropped = true;
    // The server creates the memo; only its answer never reaches the app.
    await route.fetch();
    await route.abort("connectionreset");
  });

  await writeMemo("Reply was lost");
  await expect(card("Reply was lost")).toBeVisible();
  // The first attempt reached the server and got no answer, so the memo is still queued.
  await expect.poll(() => dropped).toBe(true);
  await expectAllSent();
  await expect(card("Reply was lost").locator(WAITING)).toHaveCount(0);
  await context.unrouteAll({ behavior: "ignoreErrors" });

  expect(dropped).toBe(true);
  expect(await serverMemos("Reply was lost")).toHaveLength(1);
});

test("sets a refused memo aside with the reason and still sends the one written after it", async () => {
  await context.route(/MemoService\/CreateMemo/, async (route) => {
    const body = route.request().postDataBuffer()?.toString("utf8") ?? "";
    if (!body.includes("Refuse me")) return route.continue();
    await route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ code: "invalid_argument", message: "content is not acceptable" }),
    });
  });

  await writeMemo("Refuse me");
  await expect(card("Refuse me").locator(FAILED)).toBeVisible();
  // The reason is on the card itself, where touch can read it, with what to do next.
  await expect(card("Refuse me").getByRole("status")).toHaveText("Content is not acceptable. Edit it and save again, or discard it.");
  // Trying again unchanged would be refused again, so that is not offered.
  await expect(card("Refuse me").getByRole("button", { name: "Retry" })).toHaveCount(0);
  await expect(page.locator("aside [data-sync-status='failed']")).toContainText("1 couldn't sync");
  await writeMemo("Sent after a refusal");
  await expect(card("Sent after a refusal")).toBeVisible();
  // The refused memo stays, set aside; the one behind it goes through.
  await expectAllSent(1);
  await expect(card("Sent after a refusal").locator(WAITING)).toHaveCount(0);
  expect(await serverMemos("Sent after a refusal")).toHaveLength(1);
  expect(await serverMemos("Refuse me")).toHaveLength(0);

  // With no network as well, the row still names the memo that needs the user, and the list
  // keeps it apart from the one that only waits: waiting will not sync a refused memo.
  await stopServer();
  await writeMemo("Waiting beside a refusal");
  await expect(card("Waiting beside a refusal").locator(WAITING)).toBeVisible();
  await expect(offlineStatus()).toContainText("1 couldn't sync");
  await offlineStatus().click();
  await expect(page.getByRole("dialog").getByRole("heading")).toHaveText(["Couldn't sync", "Waiting to sync"]);
  await page.keyboard.press("Escape");
  await startServer();
  await expectAllSent(1);

  // Editing the refused memo puts it back in the queue, and now it goes through.
  await context.unrouteAll({ behavior: "ignoreErrors" });
  await card("Refuse me").getByRole("button", { name: "Edit" }).click();
  const editor = card("Refuse me").locator(".memo-editor-root[contenteditable='true']");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("Accepted after an edit");
  await card("Accepted after an edit")
    .getByRole("button", { name: /^(Save|Update)$/ })
    .click();
  await expectAllSent();
  await expect(card("Accepted after an edit").locator(`${WAITING}, ${FAILED}`)).toHaveCount(0);
  expect(await serverMemos("Accepted after an edit")).toHaveLength(1);
});

test("waits out a rate limit for as long as the server says, then sends", async () => {
  let refusedAt = 0;
  let acceptedAt = 0;
  const field = (tag: number, bytes: Buffer) => Buffer.concat([Buffer.from([tag, bytes.length]), bytes]);
  const entry = Buffer.concat([field(0x0a, Buffer.from("retry_after_seconds")), field(0x12, Buffer.from("2"))]);
  const rateLimited = Buffer.concat([field(0x0a, Buffer.from("RATE_LIMITED")), field(0x1a, entry)]);
  await context.route(/MemoService\/CreateMemo/, async (route) => {
    const body = route.request().postDataBuffer()?.toString("utf8") ?? "";
    if (!body.includes("Rate limited once")) return route.continue();
    if (refusedAt === 0) {
      refusedAt = Date.now();
      // RESOURCE_EXHAUSTED with the detail the server's rate limiter sends (server/api/ratelimit.go):
      // google.rpc.ErrorInfo { reason: "RATE_LIMITED", metadata: { retry_after_seconds: "2" } }.
      return route.fulfill({
        status: 429,
        contentType: "application/json",
        body: JSON.stringify({
          code: "resource_exhausted",
          message: "too many requests",
          details: [{ type: "google.rpc.ErrorInfo", value: rateLimited.toString("base64") }],
        }),
      });
    }
    acceptedAt ||= Date.now();
    return route.continue();
  });

  await writeMemo("Rate limited once");
  await expect.poll(() => refusedAt).toBeGreaterThan(0);
  // It is waiting, not refused.
  await expect(card("Rate limited once").locator(WAITING)).toBeVisible();
  await expect(card("Rate limited once").locator(FAILED)).toHaveCount(0);
  expect(await outbox()).toEqual({ queued: 1, rejected: 0 });

  await expectAllSent();
  await context.unrouteAll({ behavior: "ignoreErrors" });
  expect(acceptedAt - refusedAt).toBeGreaterThanOrEqual(2_000);
  expect(await serverMemos("Rate limited once")).toHaveLength(1);
});

test("sends each memo once when two tabs are open while the outbox drains", async () => {
  const second = await context.newPage();
  await second.goto("/");
  await expect(composer(second)).toBeVisible();

  const texts = ["Two tabs, first", "Two tabs, second", "Two tabs, third"];
  // Creations the server answered, by memo: a second send would show here even though the
  // server would refuse to make a second memo of it.
  const answered = new Map<string, number>();
  const count = (response: Response) => {
    if (!/MemoService\/CreateMemo/.test(response.url())) return;
    const body = response.request().postDataBuffer()?.toString("utf8") ?? "";
    for (const text of texts) if (body.includes(text)) answered.set(text, (answered.get(text) ?? 0) + 1);
  };
  context.on("response", count);

  await stopServer();
  for (const text of texts) await writeMemo(text);
  expect(await outbox()).toEqual({ queued: 3, rejected: 0 });
  // The other tab shows them too, as unsent.
  await expect(card(texts[2], second).locator(WAITING)).toBeVisible();

  await startServer();
  // The server is slow enough for both tabs to be sending at the same moment, if both were.
  await context.route(/MemoService\/CreateMemo/, async (route) => {
    await new Promise((done) => setTimeout(done, 300));
    await route.continue();
  });
  // Both tabs are told at the same moment that the connection is back.
  await Promise.all(
    [page, second].map((tab) =>
      tab.evaluate(() => {
        window.dispatchEvent(new Event("online"));
        document.dispatchEvent(new Event("visibilitychange"));
      }),
    ),
  );
  await expectAllSent();
  await expectAllSent(0, second);
  await context.unrouteAll({ behavior: "ignoreErrors" });
  context.off("response", count);

  for (const text of texts) {
    expect(answered.get(text), text).toBe(1);
    expect(await serverMemos(text)).toHaveLength(1);
    // The tab that did not send it shows it as an ordinary memo, not as nothing.
    await expect(card(text, second)).toBeVisible();
    await expect(card(text, second).locator(WAITING)).toHaveCount(0);
  }
  await second.close();
});

test("warns before signing out with an unsent memo, and keeps it when the user stays", async () => {
  await stopServer();
  await writeMemo("Unsent at sign-out");
  await expect(card("Unsent at sign-out").locator(WAITING)).toBeVisible();

  await accountRow().click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByText("Sign out and discard unsynced memos?")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.keyboard.press("Escape");

  await startServer();
  await expectAllSent();
  await expect(card("Unsent at sign-out").locator(WAITING)).toHaveCount(0);
  expect(await serverMemos("Unsent at sign-out")).toHaveLength(1);
});

test("keeps an unfinished edit through a reload, offers a choice when the memo changed elsewhere, and clears it on cancel", async () => {
  let editor = await openEdit("Written online, first");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" plus an unsaved edit");
  // The draft is written shortly after typing stops, and at once when the page goes away.
  await page.waitForTimeout(800);
  await page.reload();

  editor = await openEdit("Written online, first");
  await expect(editor).toContainText("plus an unsaved edit");
  // Nothing changed elsewhere, so there is nothing to choose.
  await expect(page.getByText("This memo changed since you started this draft.")).toHaveCount(0);
  // The memo itself was never changed.
  expect(await serverMemos("plus an unsaved edit")).toHaveLength(0);

  // Leave the editor without cancelling its draft and wait for the lock to be released.
  const released = page.waitForResponse((response) => response.url().endsWith("/ReleaseMemoEditLock") && response.ok());
  await page.getByRole("link", { name: "Calendar", exact: true }).click();
  await released;
  // The memo is saved from another device while the draft waits here.
  const [{ name }] = await serverMemos("Written online, first");
  const status = await page.evaluate(async (memo) => {
    const token = localStorage.getItem("memos_access_token");
    // As any client saves an edit: the text, and the time of the edit.
    const response = await fetch(`/api/${memo}?updateMask=content,update_time`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ content: "Written online, first (changed elsewhere)", updateTime: new Date().toISOString() }),
    });
    return response.status;
  }, name);
  expect(status).toBe(200);
  await page.goto("/");
  await expect(card("(changed elsewhere)")).toBeVisible();

  editor = await openEdit("Written online, first");
  // The draft is not thrown away and the memo is not overwritten: the user chooses.
  await expect(page.getByText("This memo changed since you started this draft.")).toBeVisible();
  await expect(editor).toContainText("plus an unsaved edit");
  // Leaving without choosing does not settle it: the choice is offered again.
  await page.reload();
  editor = await openEdit("Written online, first");
  await expect(page.getByText("This memo changed since you started this draft.")).toBeVisible();
  await expect(editor).toContainText("plus an unsaved edit");
  await page.getByRole("button", { name: "Use the current memo" }).click();
  const current = card("Written online, first").locator(".memo-editor-root[contenteditable='true']");
  await expect(current).toContainText("(changed elsewhere)");
  await expect(current).not.toContainText("plus an unsaved edit");
  expect((await serverMemos("Written online, first"))[0].content).toBe("Written online, first (changed elsewhere)");

  // Type again, then cancel: nothing is left to restore.
  await current.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" and a second try");
  await page.waitForTimeout(800);
  await card("Written online, first").getByRole("button", { name: "Cancel" }).click();
  await page.reload();
  editor = await openEdit("Written online, first");
  await expect(editor).toContainText("(changed elsewhere)");
  await expect(editor).not.toContainText("a second try");
  await card("Written online, first").getByRole("button", { name: "Cancel" }).click();
});

test("recovers stale drafts and opens the saved text again after a successful edit", async () => {
  const [{ name, content }] = await serverMemos("Written online, first");
  const seedDraft = (text: string) =>
    page.evaluate(
      ({ name, text, username }) => {
        localStorage.setItem(
          `users/${username}-edit:${name}`,
          JSON.stringify({
            kind: "memos.editor-cache",
            version: 3,
            baseUpdateTime: "2026-11-01T00:00:00.000Z",
            content: text,
            attachments: [],
          }),
        );
      },
      { name, text, username: USERNAME },
    );

  await seedDraft(`${content} with unfinished text`);
  let editor = await openEdit(content);
  await expect(page.getByText("This memo changed since you started this draft.")).toBeVisible();
  await page.getByRole("button", { name: "Keep my draft" }).click();
  await expect(editor).toHaveText(`${content} with unfinished text`);
  await expect(page.getByText("This memo changed since you started this draft.")).toHaveCount(0);
  expect((await serverMemos(content))[0].content).toBe(content);
  await page.reload();
  editor = await openEdit(content);
  await expect(editor).toHaveText(`${content} with unfinished text`);
  await expect(page.getByText("This memo changed since you started this draft.")).toHaveCount(0);
  await card(content).getByRole("button", { name: "Cancel" }).click();

  await seedDraft("");
  editor = await openEdit(content);
  await expect(editor).toHaveText(content);
  await expect(page.getByText("This memo changed since you started this draft.")).toHaveCount(0);

  const updated = `${content} with a saved edit`;
  await editor.fill(updated);
  await card(content).getByRole("button", { name: "Update", exact: true }).click();
  await expect(card(updated).locator(".memo-content-root")).toHaveText(updated);
  expect(await page.evaluate((key) => localStorage.getItem(key), `users/${USERNAME}-edit:${name}`)).toBeNull();
  expect((await serverMemos(content))[0].content).toBe(updated);

  editor = await openEdit(updated);
  await expect(editor).toHaveText(updated);
  await expect(page.getByText("This memo changed since you started this draft.")).toHaveCount(0);
  await card(content).getByRole("button", { name: "Cancel" }).click();
});

test("pauses a restored editor while checking its lock and recovers the draft if the lock expired", async () => {
  const [{ content }] = await serverMemos("Written online, first");
  const draft = `${content} and an unfinished edit after Back`;
  const editor = await openEdit(content);
  await editor.fill(draft);
  const renewURL = "**/memos.api.MemoService/AcquireMemoEditLock";
  const reply = Promise.withResolvers<void>();
  await page.route(renewURL, async (route) => {
    await reply.promise;
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      json: { code: "aborted", message: "The edit lock expired." },
    });
  });
  try {
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await expect(card(content).locator("[inert][aria-busy='true']")).toContainText(draft);
    const released = page.waitForResponse((response) => response.url().endsWith("/ReleaseMemoEditLock") && response.ok());
    reply.resolve();
    await expect(page.getByText("The edit lock expired.", { exact: true })).toBeVisible();
    await expect(editor).toHaveCount(0);
    await released;
  } finally {
    reply.resolve();
    await page.unroute(renewURL);
  }

  const recovered = await openEdit(content);
  await expect(recovered).toHaveText(draft);
  await card(content).getByRole("button", { name: "Cancel" }).click();
});

test("shows a picture that was seen before when there is no network", async () => {
  const picture = await png(240, 120, "#2f6f9f");
  await page.goto("/");
  await composer().click();
  await page.keyboard.type("With a picture");
  await page.locator("input[type='file']").first().setInputFiles({ name: "picture.png", mimeType: "image/png", buffer: picture });
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  const image = card("With a picture").locator("img").first();
  await expectAllSent();
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => !element.src.startsWith("blob:") && element.naturalWidth > 0))
    .toBe(true);
  expect((await serverMemos("With a picture"))[0].attachments).toHaveLength(1);
  // Seen once more, now through the service worker, which keeps it.
  await page.reload();
  await expect.poll(() => card("With a picture").locator("img").first().evaluate(naturalWidth)).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(async () => (await (await caches.open("memos-images")).keys()).length)).toBeGreaterThan(0);

  await context.setOffline(true);
  await page.reload();
  await expect(card("With a picture")).toBeVisible();
  await expect.poll(() => card("With a picture").locator("img").first().evaluate(naturalWidth)).toBeGreaterThan(0);
  // The page asks for the manifest with a version in the query; the kept file answers it.
  const manifest = await page.evaluate(async () => {
    const href = document.querySelector<HTMLLinkElement>("link[rel='manifest']")?.getAttribute("href") ?? "";
    const response = await fetch(href);
    return { href, ok: response.ok, name: ((await response.json()) as { name?: string }).name };
  });
  expect(manifest.href).toContain("?");
  expect(manifest.ok).toBe(true);
  expect(manifest.name).toBeTruthy();
  await context.setOffline(false);
  await expect(offlineStatus()).toHaveCount(0, { timeout: 30_000 });
});

test("reads current drawing bytes for edit validation even with an offline copy", async () => {
  const path = "/file/attachments/ReceiptCheck/drawing.png";
  const original = await png(120, 60, "#3f8f5f");
  const edited = await png(60, 60, "#8f3f5f");
  let bytes = original;
  await context.route(`**${path}`, async (route) => route.fulfill({ status: 200, contentType: "image/png", body: bytes }));
  try {
    const readWidth = (cache: RequestCache) =>
      page.evaluate(
        async ({ path, cache }) => {
          const headers = cache === "no-store" ? { "Cache-Control": "no-store" } : undefined;
          const response = await fetch(path, { cache, headers });
          const image = await createImageBitmap(await response.blob());
          const width = image.width;
          image.close();
          return width;
        },
        { path, cache },
      );
    expect(await readWidth("default")).toBe(120);
    await expect.poll(() => page.evaluate(async (url) => Boolean(await (await caches.open("memos-images")).match(url)), path)).toBe(true);
    bytes = edited;
    expect(await readWidth("no-store")).toBe(60);
  } finally {
    await context.unroute(`**${path}`);
  }
});

test("keeps only complete, modest, same-origin images, and shows a changed one after one online view", async () => {
  const small = await png(120, 60, "#3f8f5f");
  const narrow = await png(60, 60, "#8f3f5f");
  let drawingRequests = 0;
  let goneRequests = 0;
  // The server's answers for five attachments, as it would give them.
  await context.route(/\/file\/attachments\/CacheRule/, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.includes("CacheRuleSmall")) return route.fulfill({ status: 200, contentType: "image/png", body: small });
    if (pathname.includes("CacheRuleBig")) {
      return route.fulfill({ status: 200, contentType: "image/png", body: Buffer.alloc(6 * 1024 * 1024, 1) });
    }
    if (pathname.includes("CacheRuleAudio")) return route.fulfill({ status: 200, contentType: "audio/mpeg", body: Buffer.alloc(2048, 1) });
    if (pathname.includes("CacheRuleGone")) {
      // An attachment that is deleted after its first view.
      goneRequests++;
      return goneRequests === 1 ? route.fulfill({ status: 200, contentType: "image/png", body: small }) : route.fulfill({ status: 404 });
    }
    if (pathname.includes("CacheRuleExternal")) {
      // External storage: the file server answers with a redirect to another origin.
      return route.fulfill({ status: 302, headers: { location: `http://${PLAIN_HTTP_HOST}:${WEB_PORT}/logo.webp` } });
    }
    // A drawing that is edited after its first view: same address, new content.
    drawingRequests++;
    return route.fulfill({ status: 200, contentType: "image/png", body: drawingRequests === 1 ? small : narrow });
  });

  const cached = () =>
    page.evaluate(async () =>
      (await (await caches.open("memos-images")).keys())
        .map((request) => new URL(request.url).pathname)
        .filter((path) => path.includes("CacheRule")),
    );
  const fetched = (path: string) => page.evaluate(async (url) => (await (await fetch(url)).arrayBuffer()).byteLength, path);
  // An <img> asks the way a memo's picture does; resolves with the width that was drawn.
  const shown = (path: string) =>
    page.evaluate(
      (url) =>
        new Promise<number>((done) => {
          const image = new Image();
          image.onload = () => done(image.naturalWidth);
          image.onerror = () => done(-1);
          image.src = url;
        }),
      path,
    );

  // The worker answers these requests: the control is kept, which also shows the others went through it.
  expect(await shown("/file/attachments/CacheRuleSmall/small.png")).toBe(120);
  await expect.poll(cached).toEqual(["/file/attachments/CacheRuleSmall/small.png"]);

  expect(await fetched("/file/attachments/CacheRuleBig/big.png")).toBe(6 * 1024 * 1024);
  expect(await fetched("/file/attachments/CacheRuleAudio/voice.mp3")).toBe(2048);
  expect(await shown("/file/attachments/CacheRuleExternal/external.webp")).toBeGreaterThan(0);
  // One more kept image proves the worker had time to store the three above if it were going to.
  expect(await shown("/file/attachments/CacheRuleDrawing/drawing.png")).toBe(120);
  await expect.poll(cached).toEqual(["/file/attachments/CacheRuleSmall/small.png", "/file/attachments/CacheRuleDrawing/drawing.png"]);

  // The drawing changed on the server. The next view still shows the kept one at once and
  // fetches the new one behind it; the view after that shows the new content.
  // Each view is a new page load: within one, the browser reuses the picture it has drawn.
  expect(await shown("/file/attachments/CacheRuleGone/gone.png")).toBe(120);
  await expect.poll(cached).toContain("/file/attachments/CacheRuleGone/gone.png");
  await page.reload();
  expect(await shown("/file/attachments/CacheRuleDrawing/drawing.png")).toBe(120);
  await expect.poll(() => drawingRequests).toBe(2);
  // The other attachment was deleted on the server. The refresh behind this view is refused,
  // and the kept picture goes with it.
  await shown("/file/attachments/CacheRuleGone/gone.png");
  await expect.poll(() => goneRequests).toBe(2);
  await expect.poll(cached).not.toContain("/file/attachments/CacheRuleGone/gone.png");
  await context.unrouteAll({ behavior: "ignoreErrors" });
  await context.setOffline(true);
  await page.reload();
  await expect.poll(() => shown("/file/attachments/CacheRuleDrawing/drawing.png")).toBe(60);
  await context.setOffline(false);
  await expect(offlineStatus()).toHaveCount(0, { timeout: 30_000 });
});

test("drops an image after a refusal or an oversized replacement, and bypasses stale bytes for edit checks", async () => {
  const url = "/file/attachments/Replacement/drawing.png";
  const original = await png(10, 10, "#101010");
  const latest = await png(20, 20, "#202020");
  let body = original;
  let status = 200;
  let reachable = true;
  await context.route("**" + url, (route) =>
    reachable ? route.fulfill({ status, contentType: "image/png", body }) : route.abort("connectionrefused"),
  );
  const stored = () => page.evaluate(async (url) => Boolean(await caches.match(url, { cacheName: "memos-images" })), url);
  const read = (cache: RequestCache = "default") =>
    page.evaluate(
      async ({ url, cache }) => {
        const headers = cache === "no-store" ? { "Cache-Control": "no-store" } : undefined;
        const response = await fetch(url, { cache, headers });
        return { status: response.status, size: (await response.blob()).size };
      },
      { url, cache },
    );
  try {
    await read();
    await expect.poll(stored).toBe(true);
    expect(latest.length).not.toBe(original.length);
    body = latest;
    expect(await read("no-store")).toEqual({ status: 200, size: latest.length });
    reachable = false;
    await expect(read("no-store")).rejects.toThrow();
    reachable = true;
    body = Buffer.alloc(6 * 1024 * 1024);
    await read();
    await expect.poll(stored).toBe(false);
    expect((await read()).size).toBe(body.length);
    body = original;
    await read();
    await expect.poll(stored).toBe(true);
    status = 401;
    await read();
    await expect.poll(stored).toBe(false);
    expect((await read()).status).toBe(401);
  } finally {
    await context.unroute("**" + url);
  }
});

test("serves a static file on direct navigation while offline", async () => {
  const tab = await context.newPage();
  try {
    await context.setOffline(true);
    const response = await tab.goto("/favicon.svg");
    expect(response?.headers()["content-type"]).toContain("image/svg+xml");
  } finally {
    await context.setOffline(false);
    await tab.close();
  }
});

test("keeps an image placed in the text with no network, through a reload, and sends it with the memo", async () => {
  const picture = await png(120, 60, "#9f6f2f");
  await page.goto("/");
  await stopServer();
  await composer().click();
  await page.keyboard.type("Image in the text");
  await page.keyboard.press("Enter");
  // The ＋ menu's Insert image: its file input takes pictures only.
  await page
    .locator("input[type='file'][accept='image/*']")
    .first()
    .setInputFiles({ name: "inline.png", mimeType: "image/png", buffer: picture });

  // The upload gets no answer; the image is placed all the same, from its local bytes.
  await expect.poll(() => composer().locator("img").first().evaluate(naturalWidth)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(card("Image in the text").locator(WAITING)).toBeVisible();
  await expect.poll(() => card("Image in the text").locator("img").first().evaluate(naturalWidth)).toBeGreaterThan(0);

  // A memo with a file survives a reload while the server is still away.
  await page.reload();
  await expect(card("Image in the text").locator(WAITING)).toBeVisible();
  await expect.poll(() => card("Image in the text").locator("img").first().evaluate(naturalWidth)).toBeGreaterThan(0);
  expect(await outbox()).toEqual({ queued: 1, rejected: 0 });

  await startServer();
  await expectAllSent();
  const sent = await serverMemos("Image in the text");
  // Exactly one memo with one attachment, and the text refers to that attachment.
  expect(sent).toHaveLength(1);
  expect(sent[0].attachments).toHaveLength(1);
  expect(sent[0].content).toContain(`/file/${sent[0].attachments[0].name}`);
  await page.reload();
  await expect
    .poll(() =>
      card("Image in the text")
        .locator("img")
        .first()
        .evaluate((element: HTMLImageElement) => !element.src.startsWith("blob:") && element.naturalWidth > 0),
    )
    .toBe(true);
});

test("recovers when the browser throws the site's storage away", async () => {
  await page.goto("/");
  await expect(composer()).toBeVisible();

  // First while the page is open: the database goes, as it can under storage pressure.
  await page.evaluate(
    () =>
      new Promise<void>((done, fail) => {
        // Only a finished deletion counts. While it is blocked it is still under way.
        const request = indexedDB.deleteDatabase("memos-offline");
        request.onsuccess = () => done();
        request.onerror = () => fail(request.error);
      }),
  );
  await stopServer();
  await writeMemo("Written after the database was deleted");
  // The app opened a new database for it, and the memo is as safe as any other.
  expect(await outbox()).toEqual({ queued: 1, rejected: 0 });
  await startServer();
  await expectAllSent();
  expect(await serverMemos("Written after the database was deleted")).toHaveLength(1);

  // Then everything a script can write, as Safari does to a site left unvisited for a week:
  // the worker, its caches, the database and local storage. Only the session cookie remains.
  await page.evaluate(async () => {
    for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
    for (const name of await caches.keys()) await caches.delete(name);
    await new Promise<void>((done, fail) => {
      const request = indexedDB.deleteDatabase("memos-offline");
      request.onsuccess = () => done();
      request.onerror = () => fail(request.error);
    });
    localStorage.clear();
  });
  await page.reload();

  // The next visit is an ordinary online start: still signed in, with nothing to explain.
  await expect(composer()).toBeVisible();
  await dismissGuide(page);
  await expect(page.getByRole("textbox", { name: "Username" })).toHaveCount(0);
  await expect(card("Written after the database was deleted")).toBeVisible();
  // And it installs itself and keeps a reading copy again, ready for the next time offline.
  await waitForShell();
  await expect.poll(async () => (await kept()).views).toBeGreaterThan(0);
  await expect.poll(async () => (await kept()).snapshots).toBeGreaterThan(0);
  await context.setOffline(true);
  await page.reload();
  await expect(card("Written after the database was deleted")).toBeVisible();
  await expect(offlineStatus()).toBeVisible();
  await context.setOffline(false);
  await expect(offlineStatus()).toHaveCount(0, { timeout: 30_000 });
});

test("offers a reload when a new version is deployed, and switches only when asked, leaving an open editor alone", async () => {
  await page.reload();
  await waitForShell();
  await composer().click();
  await page.keyboard.type("Typing while a new version arrives");
  const other = await context.newPage();
  await other.goto("/");
  await expect(composer(other)).toBeVisible();
  test.slow();
  const dist = resolve(SW_FILE, "..");
  const builds = mkdtempSync(resolve(dist, "../node_modules/.cache/offline-upgrade-"));
  const original = resolve(builds, "original");
  const next = resolve(builds, "next");
  const about = readdirSync(resolve(dist, "assets")).find((file) => /^About-.*\.js$/.test(file));
  if (!about) throw new Error("Missing About chunk");
  const language = readdirSync(resolve(dist, "assets")).find((file) => file.startsWith("zh-Hans-"));
  if (!language) throw new Error("Missing language chunk");
  const languageUrl = `/assets/${language}`;
  await page.evaluate(async (url) => {
    await (await fetch(url)).arrayBuffer();
  }, languageUrl);
  await expect.poll(() => page.evaluate(async (url) => Boolean(await caches.match(url)), languageUrl)).toBe(true);
  let loads = 0;
  const counted = () => loads++;
  const fetched = new Set<string>();
  const recordFetch = (request: import("@playwright/test").Request) => {
    if (request.serviceWorker()) fetched.add(new URL(request.url()).pathname);
  };
  page.on("load", counted);
  try {
    const { build } = await import("vite");
    await build({
      build: { outDir: next },
      logLevel: "error",
      plugins: [
        {
          name: "offline-upgrade-fixture",
          transform(code, id) {
            if (id.endsWith("/pages/About.tsx")) return code + '\nconsole.info("Updated About page");';
          },
        },
      ],
    });
    expect(existsSync(resolve(next, "assets", about))).toBe(false);
    const unchanged = readdirSync(resolve(next, "assets")).find(
      (file) => file.startsWith("utils-vendor-") && existsSync(resolve(dist, "assets", file)),
    );
    expect(unchanged).toBeDefined();
    context.on("request", recordFetch);
    renameSync(dist, original);
    renameSync(next, dist);
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update());

    await expect(updateNotice()).toBeVisible({ timeout: 30_000 });
    expect(fetched.has("/index.html")).toBe(true);
    expect(fetched.has(`/assets/${unchanged}`)).toBe(false);
    expect(fetched.has(languageUrl)).toBe(false);
    const nextVersion = readFileSync(SW_FILE, "utf8").match(/"version":"([a-f0-9]{12})"/)?.[1];
    expect(nextVersion).toBeDefined();
    expect(
      await page.evaluate(async ({ cacheName, url }) => Boolean(await caches.match(url, { cacheName })), {
        cacheName: `memos-shell-${nextVersion}`,
        url: languageUrl,
      }),
    ).toBe(true);
    await expect(updateNotice()).toContainText("Memos was updated");
    await expect(updateNotice()).toContainText("Reload");
    // It is a row in the sidebar, not something laid over the page: the composer's button is not covered.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // Still the old worker: the page was not reloaded behind the user's back, and the text is as it was.
    expect(await page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.waiting))).toBe(true);
    expect(loads).toBe(0);
    await expect(composer()).toContainText("Typing while a new version arrives");
    await composer().click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("Backspace");

    await context.setOffline(true);
    await Promise.all([page.waitForEvent("load"), updateNotice().click()]);
    await expect(composer()).toBeVisible();
    await expect.poll(() => page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.waiting))).toBe(false);

    // The other tab was offered the same reload, and its worker has since been put in charge
    // by the first. Its button still works: there is nothing left to wait for, so it reloads.
    const type = await other.evaluate(async (url) => (await fetch(url)).headers.get("content-type"), "/assets/" + about);
    expect(type).toContain("javascript");
    await expect(updateNotice(other)).toBeVisible();
    await Promise.all([other.waitForEvent("load"), updateNotice(other).click()]);
    await expect(composer(other)).toBeVisible();
    await expect(updateNotice(other)).toHaveCount(0);
  } finally {
    context.off("request", recordFetch);
    await other.close();
    page.off("load", counted);
    await context.setOffline(false);
    if (existsSync(original)) {
      if (existsSync(dist)) renameSync(dist, next);
      renameSync(original, dist);
    }
    rmSync(builds, { recursive: true, force: true });
  }
});

test("stays signed in when the server answers startup with an error of its own", async () => {
  await page.goto("/");
  await expect(composer()).toBeVisible();
  // The server is up but not well: it answers the session check with a 500.
  await context.route(/AuthService\/(GetCurrentUser|RefreshToken)/, (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ code: "internal", message: "database is locked" }),
    }),
  );
  await page.reload();

  // Not the sign-in page. A 500 says nothing about the session, so the app starts as this
  // user from what it kept, and nothing is deleted.
  await expect(accountRow()).toBeVisible();
  await expect(composer()).toBeVisible();
  expect(new URL(page.url()).pathname).not.toContain("/auth");
  expect(await page.evaluate(() => localStorage.getItem("memos_access_token"))).toBeTruthy();
  expect((await kept()).snapshots).toBeGreaterThan(0);

  // The server is well again, and startup is tried again by itself, with no reload.
  const answered = page.waitForResponse((response) => /AuthService\/GetCurrentUser/.test(response.url()) && response.ok(), {
    timeout: 30_000,
  });
  await context.unrouteAll({ behavior: "ignoreErrors" });
  await answered;
  await expect(accountRow()).toBeVisible();
});

test("leaves nothing of the account behind after signing out", async () => {
  await accountRow().click();
  // Signing out ends with a fresh load of the sign-in page. The form shows before that load,
  // so waiting for the form alone would look at a page that is about to go away.
  await Promise.all([page.waitForEvent("load"), page.getByRole("button", { name: "Sign out" }).click()]);
  await expect(page.getByRole("textbox", { name: "Username" })).toBeVisible();

  // The account's copy is gone. The app itself, which holds no user data, stays installed.
  expect(await kept()).toEqual({ views: 0, snapshots: 0, images: false });
  expect(await outbox()).toEqual({ queued: 0, rejected: 0 });
  expect(await page.evaluate(async () => (await caches.keys()).some((name) => name.startsWith("memos-shell-")))).toBe(true);
});

test("lands on sign-in when the session was revoked, and keeps nothing of it", async () => {
  await signIn(page);
  await expect.poll(async () => (await kept()).snapshots).toBeGreaterThan(0);
  await expect.poll(async () => (await kept()).views).toBeGreaterThan(0);

  // The short-lived token has run out, and the server no longer renews the session.
  await context.clearCookies();
  await page.evaluate(() => {
    localStorage.removeItem("memos_access_token");
    localStorage.removeItem("memos_token_expires_at");
  });
  await page.reload();

  // The server answered, and refused: that is a sign-out, unlike a server that gives no answer.
  await expect(page.getByRole("textbox", { name: "Username" })).toBeVisible();
  await expect(page.getByText("Can't reach Memos")).toHaveCount(0);
  await expect.poll(kept).toEqual({ views: 0, snapshots: 0, images: false });
});

test("queues and sends on a plain-HTTP origin, where nothing can be kept for reading", async ({ browser }) => {
  const plainContext = await browser.newContext({ baseURL: `http://${PLAIN_HTTP_HOST}:${WEB_PORT}` });
  const plain = await plainContext.newPage();
  try {
    await plain.goto("/");
    // Not localhost and not HTTPS: the browser gives this origin no service worker.
    expect(await plain.evaluate(() => window.isSecureContext)).toBe(false);
    await signIn(plain);
    expect(await plain.evaluate(() => "serviceWorker" in navigator)).toBe(false);

    await stopServer(plainContext);
    await writeMemo("Written on plain HTTP", plain);
    await expect(card("Written on plain HTTP", plain).locator(WAITING)).toBeVisible();
    await expect(offlineStatus(plain)).toBeVisible();
    expect(await outbox(plain)).toEqual({ queued: 1, rejected: 0 });

    // The unsent memo is in the browser's database, so it outlives the page.
    await plain.reload();
    await expect(plain.getByText("Can't reach Memos")).toBeVisible();
    expect(await outbox(plain)).toEqual({ queued: 1, rejected: 0 });

    await startServer(plainContext);
    await expect(composer(plain)).toBeVisible({ timeout: 60_000 });
    await expectAllSent(0, plain);
    await expect(card("Written on plain HTTP", plain).locator(WAITING)).toHaveCount(0);
    expect(await serverMemos("Written on plain HTTP", plain)).toHaveLength(1);

    // The switch is there, off, and says why.
    await plain.goto("/setting#preference");
    const keep = plain.getByRole("switch", { name: "Offline reading" });
    await expect(keep).toBeDisabled();
    await expect(keep).not.toBeChecked();
    await expect(plain.getByText("Needs HTTPS")).toBeVisible();
  } finally {
    await plainContext.close();
  }
});
