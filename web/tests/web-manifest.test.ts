import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

const root = resolve(__dirname, "..");
const manifest = JSON.parse(readFileSync(resolve(root, "public/site.webmanifest"), "utf8")) as {
  id: string;
  start_url: string;
  scope: string;
  display: string;
  theme_color?: string;
  background_color: string;
  icons: ManifestIcon[];
};
const page = readFileSync(resolve(root, "index.html"), "utf8");

describe("the web app manifest", () => {
  it("gives the installed app a fixed identity at the root", () => {
    // Without an id a browser derives one from start_url, and a later change to that
    // address would make every installed copy a different app.
    expect(manifest.id).toBe("/");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
  });

  it("names icons that exist, in the sizes and purposes a browser asks for", () => {
    for (const icon of manifest.icons) {
      const file = icon.src.split("?")[0];
      expect(existsSync(resolve(root, "public", `.${file}`)), file).toBe(true);
    }
    const sizesFor = (purpose: string) => manifest.icons.filter((icon) => icon.purpose === purpose).map((icon) => icon.sizes);
    expect(sizesFor("any")).toEqual(["192x192", "512x512"]);
    // A maskable icon is cropped to the launcher's shape, so it is its own padded file.
    expect(sizesFor("maskable")).toEqual(["512x512"]);
    const srcFor = (purpose: string) => manifest.icons.filter((icon) => icon.purpose === purpose).map((icon) => icon.src);
    expect(srcFor("any")).not.toContain(srcFor("maskable")[0]);
  });

  it("uses the page's own light background for the splash screen", () => {
    const light = /<meta name="theme-color" media="\(prefers-color-scheme: light\)" content="([^"]+)"/.exec(page)?.[1];
    expect(light).toBeDefined();
    expect(manifest.background_color).toBe(light);
  });

  it("sets no theme color, so Android's navigation bar can follow the system's dark mode", () => {
    // Chrome paints an installed app's navigation bar with this single color in light and dark alike.
    // The page's theme-color meta tags color the status bar instead.
    expect(manifest.theme_color).toBeUndefined();
  });

  it("is linked from the page under the address the server keeps fresh", () => {
    expect(page).toMatch(/<link rel="manifest" href="\/site\.webmanifest(\?[^"]*)?"/);
  });
});
