import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark", "paper"]) {
  test(`${theme}: source mode stays transparent and rich code keeps its background`, async ({ page }, testInfo) => {
    await page.goto("/tests/browser/editor-style.html");
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);

    for (const id of ["empty-source", "filled-source"]) {
      await expect(page.locator(`#${id} > .mbe-source`)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    }

    const code = page.locator("#rich-code > .mbe-block");
    await expect(code).toBeVisible();
    const expected = await code.evaluate(() => {
      const sample = document.createElement("div");
      sample.style.backgroundColor = "var(--mu-well)";
      document.body.append(sample);
      const color = getComputedStyle(sample).backgroundColor;
      sample.remove();
      return color;
    });
    expect(expected).not.toBe("rgba(0, 0, 0, 0)");
    await expect(code).toHaveCSS("background-color", expected);
    await page.locator("main").screenshot({ path: testInfo.outputPath(`${theme}.png`) });
  });
}

test("rich memo text stays aligned when editing", async ({ page }) => {
  await page.goto("/tests/browser/editor-style.html");
  await expect(page.locator("#editing h2")).toBeVisible();
  const layouts = await page.locator("#reading, #editing").evaluateAll((roots) =>
    roots.map((root) => {
      let bottom = root.previousElementSibling!.getBoundingClientRect().bottom;
      const gaps = Array.from(root.children)
        .filter((block) => block.getBoundingClientRect().height > 0)
        .map((block) => {
          const rect = block.getBoundingClientRect();
          const gap = rect.top - bottom;
          bottom = rect.bottom;
          return gap;
        });
      const starts = Array.from(root.querySelectorAll(".mbe-list-item .mbe-content"), (item) => item.getBoundingClientRect().left);
      return { gaps, starts, height: root.getBoundingClientRect().height };
    }),
  );
  expect(layouts[0].gaps).toEqual([8, 6, 8, 8, 2, 12, 12, 12]);
  expect(layouts[0].starts[0]).toBe(layouts[0].starts[1]);
  expect(layouts[1]).toEqual(layouts[0]);
});

test("the page scrolls after editing a list that fits a taller window and clearing the filter", async ({ page, isMobile }) => {
  test.skip(isMobile, "Exercises desktop wheel scrolling");
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto("/tests/browser/editor-style.html");
  const editor = page.locator("#editing");
  await expect(editor.locator("h2")).toBeVisible();
  await page.locator("main > :not(:has(#editing))").evaluateAll((items) => {
    for (const item of items) item.remove();
  });
  // Only the viewport grows. The list's ResizeObserver won't fire again before the edit.
  const list = page.locator("main");
  await list.evaluate((element) => {
    element.style.minHeight = "650px";
  });
  await expect(list).toHaveCSS("height", "650px");
  await page.mouse.move(600, 500);
  await page.mouse.wheel(0, 100);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(list).toHaveCSS("height", "650px");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
  await editor.locator("h2").click();
  await page.keyboard.type("x");
  await expect(editor.locator("h2")).toContainText("x");
  await editor.blur();

  // Clearing a filter brings back more cards. A programmatic scroll works even when WebKit ignores the wheel.
  await list.evaluate((element) => {
    const cards = document.createElement("div");
    cards.style.height = "200vh";
    element.append(cards);
  });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.mouse.move(600, 600);
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 400);
      return page.evaluate(() => window.scrollY);
    })
    .toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.style.overflowY)).toBe("");
});
