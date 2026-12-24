import { expect, type Page } from "@playwright/test";

const USERNAME = "offline";
// A throwaway password for the throwaway instance this suite starts.
const PASSWORD = "offline-suite-Password-1";

export async function signIn(target: Page) {
  await target.getByRole("textbox", { name: "Username" }).fill(USERNAME);
  await target.getByRole("textbox", { name: "Password" }).fill(PASSWORD);
  await target.locator("button[type='submit']").click();
  await expect(target.locator(".memo-editor-root[contenteditable='true']").first()).toBeVisible();
  await dismissGuide(target);
}

/** The welcome guide opens over the timeline, a moment after it, until it has been dismissed in this browser. */
export async function dismissGuide(target: Page) {
  const guide = target.getByRole("dialog");
  await guide.waitFor({ state: "visible", timeout: 3_000 }).catch(() => undefined);
  await expect(async () => {
    if (await guide.isVisible()) await target.keyboard.press("Escape");
    await expect(guide).toHaveCount(0, { timeout: 1_500 });
  }).toPass({ timeout: 15_000 });
}

export async function apiHeaders(page: Page) {
  const token = await page.evaluate(() => localStorage.getItem("memos_access_token"));
  return { authorization: `Bearer ${token}` };
}
