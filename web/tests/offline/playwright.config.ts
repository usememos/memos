import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

/**
 * Offline mode in a real browser: the production build, served with its service worker,
 * against a memos server started on an empty data directory. Run `pnpm test:offline`,
 * which builds first. Chromium only: Playwright drives service workers nowhere else.
 */
const WEB_ROOT = resolve(__dirname, "../..");
const REPO_ROOT = resolve(WEB_ROOT, "..");
const DATA_DIR = resolve(WEB_ROOT, "node_modules/.cache/memos-offline-data");
export const WEB_PORT = 3075;
export const API_PORT = 3076;
/**
 * A second name for this machine. A browser treats it as an ordinary plain-HTTP site, not
 * as localhost, so it is where the suite checks what works without HTTPS. `.test` never
 * resolves on the internet; the browser is told where it is.
 */
export const PLAIN_HTTP_HOST = "plain.memos.test";

export default defineConfig({
  testDir: ".",
  testMatch: ["offline.spec.ts", "online.spec.ts"],
  workers: 1,
  fullyParallel: false,
  reporter: "list",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  outputDir: "../../node_modules/.cache/offline-browser-results",
  use: { baseURL: `http://localhost:${WEB_PORT}`, trace: "retain-on-failure" },
  projects: [
    {
      name: "desktop",
      // PLAYWRIGHT_CHANNEL=chrome runs an installed Chrome where Playwright's own build is not downloaded.
      use: {
        browserName: "chromium",
        channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
        viewport: { width: 1280, height: 900 },
        // The suite only talks to servers on this machine, so a system proxy is left out of it.
        launchOptions: { args: [`--host-resolver-rules=MAP ${PLAIN_HTTP_HOST} 127.0.0.1`, "--no-proxy-server"] },
      },
    },
  ],
  webServer: [
    {
      cwd: REPO_ROOT,
      // A fresh instance every run, so the first test can create its admin. One user drives the
      // whole suite in under a minute, which is more than the 600 requests a person is allowed
      // in that time; the rate-limit test supplies the server's refusal itself.
      command: `rm -rf "${DATA_DIR}" && mkdir -p "${DATA_DIR}" && go run -buildvcs=true ./cmd/memos --port ${API_PORT} --data "${DATA_DIR}" --rate-limit=false`,
      url: `http://localhost:${API_PORT}/healthz`,
      reuseExistingServer: false,
      timeout: 240_000,
    },
    {
      cwd: WEB_ROOT,
      // The built app, with API calls proxied to the server above as a reverse proxy would.
      command: `pnpm exec vite preview --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      env: { DEV_PROXY_SERVER: `http://localhost:${API_PORT}`, __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: PLAIN_HTTP_HOST },
      url: `http://localhost:${WEB_PORT}/sw.js`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
