import { defineConfig } from "@playwright/test";
import config from "./playwright.config";

export default defineConfig({
  ...config,
  // PLAYWRIGHT_WEBKIT=1 runs the desktop scrolling regression on WebKit.
  projects: process.env.PLAYWRIGHT_WEBKIT === "1" ? [{ name: "webkit", use: { browserName: "webkit" } }] : config.projects,
  testMatch: "editor-style.spec.ts",
  outputDir: "../../node_modules/.cache/editor-style-browser-results",
});
