import { createServer } from "node:http";
import { Code } from "@connectrpc/connect";
import { expect, test } from "@playwright/test";
import { apiHeaders, signIn } from "./session";

// Exercise the production client and the same disposable Memos instance as the offline suite.
test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await signIn(page);
});

test.describe("narrow editor toolbar", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 800 } });

  test("tapping the add and audience icons keeps the Space memo draft", async ({ page }) => {
    const headers = await apiHeaders(page);
    const space = await page.request.post("/api/spaces", { headers, data: { title: "Design team" } });
    expect(space.ok()).toBe(true);
    const content = "Team meeting notes";
    const memo = await page.request.post("/api/memos", {
      headers,
      data: { content, space: (await space.json()).name, visibility: "SPACE" },
    });
    expect(memo.ok()).toBe(true);
    await page.reload();
    const card = page.locator("article", { hasText: content });
    await card.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
    const editor = card.locator(".memo-editor-root");
    await editor.press("Control+End");
    await page.keyboard.type(" Bring copies.");

    // Leave as little room as long translations do without changing the shared account's language.
    await page.addStyleTag({ content: "article button { font-size: 22px }" });
    for (const [trigger, menu] of [
      ["Add", "Add"],
      ["Design team · Space members", "Visibility"],
    ]) {
      // Tap the visible glyph, which can extend beyond its button into a neighboring action.
      const icon = card.getByRole("button", { name: trigger, exact: true }).locator("svg").last();
      const { x, y } = await icon.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
      await page.touchscreen.tap(x, y);
      await expect(page.getByRole("menu", { name: menu, exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(editor).toContainText("Bring copies.");
    }
  });
});

test("changes the audience only for unshared memos and explains how to retry the others", async ({ page }) => {
  const headers = await apiHeaders(page);
  const space = await page.request.post("/api/spaces", { headers, data: { title: "Design" } });
  expect(space.ok()).toBe(true);
  const { name: spaceName } = await space.json();
  const createMemo = async (content: string) => {
    const response = await page.request.post("/api/memos", { headers, data: { content, space: spaceName, visibility: "PRIVATE" } });
    expect(response.ok()).toBe(true);
    return (await response.json()).name as string;
  };
  const shared = await createMemo("Design notes with link");
  const unshared = await createMemo("Design notes without link");
  const share = await page.request.post(`/api/${shared}/shares`, { headers, data: {} });
  expect(share.ok()).toBe(true);

  await page.reload();
  await page.locator("article", { hasText: "Design notes with link" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: /Select · Design notes without link/ }).click();
  await page.getByRole("button", { name: "More", exact: true }).last().click();
  await page.getByRole("menuitem", { name: "Change visibility" }).click();
  await page.getByRole("radio", { name: /Design/ }).click();
  let writes = 0;
  page.on("request", (request) => {
    if (request.url().endsWith(".MemoService/UpdateMemo")) writes++;
  });
  await page.getByRole("button", { name: "Update (2)" }).click();
  await expect(page.getByRole("button", { name: "1 selected" })).toBeVisible();
  await expect(page.getByText(/1 failed .*Revoke active share links/)).toBeVisible();
  expect(writes).toBe(2);
  const visibility = async (name: string) => (await (await page.request.get(`/api/${name}`, { headers })).json()).visibility;
  expect(await visibility(shared)).toBe("PRIVATE");
  expect(await visibility(unshared)).toBe("SPACE");
});

test("requires consent before indexing private memos, finds them by meaning and stops when disabled", async ({ page }) => {
  // Use fixed vectors so this checks semantic search without sending any text off the machine.
  const inputs: string[] = [];
  const provider = createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/v1/models") {
      response.end(JSON.stringify({ object: "list", data: [{ id: "local-test", object: "model", owned_by: "local" }] }));
      return;
    }
    if (request.url !== "/v1/embeddings") {
      response.writeHead(404).end();
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    const { input }: { input: string[] } = JSON.parse(body);
    inputs.push(...input);
    const data = input.map((text, index) => ({
      index,
      object: "embedding",
      embedding: /dentist|root canal/i.test(text) ? [1, 0] : [0, 1],
    }));
    response.end(JSON.stringify({ object: "list", model: "local-test", data, usage: { total_tokens: 1, prompt_tokens: 1 } }));
  });
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  try {
    const address = provider.address();
    if (!address || typeof address === "string") throw new Error("Missing local provider address");
    const headers = await apiHeaders(page);
    const content = "Root canal appointment";
    const memo = await page.request.post("/api/memos", { headers, data: { content, visibility: "PRIVATE" } });
    expect(memo.ok()).toBe(true);
    const endpoint = `http://127.0.0.1:${address.port}/v1`;
    const settings = await page.request.patch("/api/instance/settings/AI", {
      headers,
      data: { aiSetting: { providers: [{ id: "local", title: "Local", type: "OPENAI_COMPATIBLE", endpoint }] } },
    });
    expect(settings.ok()).toBe(true);
    const expectDisabled = async () => {
      const response = await page.request.get("/api/memos:semanticSearch", { headers, params: { query: "dentist" } });
      expect(response.status()).toBe(400);
      expect(await response.json()).toMatchObject({ code: Code.FailedPrecondition });
    };
    await page.goto("/setting#ai");
    const form = page.getByRole("form", { name: "AI search" });
    const select = form.getByRole("combobox", { name: "Provider" });
    const save = form.getByRole("button", { name: "Save" });
    await select.click();
    await page.getByRole("option", { name: /Local/ }).click();
    await form.getByRole("combobox", { name: "Model" }).fill("local-test");
    await page.keyboard.press("Tab");
    await save.click();
    const confirmation = page.getByRole("alertdialog");
    await expect(confirmation).toContainText("private memos included");
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    await expectDisabled();
    expect(inputs).toEqual([]);

    await save.click();
    await confirmation.getByRole("button", { name: "Turn on" }).click();
    await expect(form.getByRole("status")).toContainText(/[1-9]\d* memos? indexed/);
    expect(inputs).toContainEqual(expect.stringContaining(content));
    await page.goto("/");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByRole("combobox").fill("dentist");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.getByText("1 memo about dentist")).toBeVisible();
    expect(inputs).toContain("dentist");
    await expect(page.locator("article", { hasText: content })).toBeVisible();

    await page.goto("/setting#ai");
    await select.click();
    await page.getByRole("option", { name: /None/ }).click();
    await save.click();
    await expect(form.getByRole("status")).toHaveCount(0);
    await expectDisabled();
  } finally {
    provider.close();
  }
});
