import { create } from "@bufbuild/protobuf";
import { describe, expect, it } from "vitest";
import { isTrustedIframeSrc } from "@/lib/html-sanitize-schema";
import { memoResolveUrl } from "@/lib/memo-markdown";
import { sanitizeMemoHtml } from "@/lib/sanitized-html";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";

// As the editor hands raw HTML to `sanitizeHtml`: parsed by the browser into a fragment that is not in the page.
const renderHtml = (source: string): string | null => {
  const template = document.createElement("template");
  template.innerHTML = source;
  const sanitized = sanitizeMemoHtml(template.content);
  if (!sanitized) return null;
  const element = document.createElement("div");
  element.append(sanitized);
  return element.innerHTML;
};

describe("raw HTML sanitization", () => {
  it("strips user-controlled inline styles from raw HTML spans", () => {
    const html = renderHtml('<span style="position:fixed;inset:0;z-index:99999">overlay</span>');
    expect(html).toContain("overlay");
    expect(html).not.toMatch(/style=/);
    expect(html).not.toMatch(/position:fixed/);
  });

  it("keeps a tile's background color, padding and corner radius on a div, rewritten from the parsed values", () => {
    const html = renderHtml(
      '<div style="background: #FFF; padding: 10px 14px; border-radius: 10px; position: fixed; inset: 0; background-image: url(https://evil.example/t.png)">x</div>',
    );
    expect(html).toContain('style="background-color: rgb(255, 255, 255); padding: 10px 14px; border-radius: 10px"');
    expect(html).not.toMatch(/position|inset|url\(|evil/);
    expect(renderHtml('<div style="background-color: hsl(40 20% 95%)">x</div>')).toContain("background-color: rgb(245, 243, 240)");
    expect(renderHtml('<div style="background-color: rgba(0, 0, 0, 0.05)">x</div>')).toContain("background-color: rgba(0, 0, 0, 0.05)");
    expect(renderHtml('<div style="background-color: silver">x</div>')).toContain("background-color: rgb(192, 192, 192)");
  });

  it("holds a tile's padding and corner radius to their limits", () => {
    const html = renderHtml('<div style="padding: 999px 4px 3em 0; border-radius: 80px 60%">x</div>');
    expect(html).toContain("padding: 32px 4px 2em 0px; border-radius: 24px 50%");
  });

  it("drops every style value that is not a plain color or length", () => {
    for (const style of [
      "background: url(https://evil.example/t.png)",
      "background-color: var(--mu-surface)",
      "background-color: expression(alert(1))",
      "background: #fff url(https://evil.example/t.png)",
      "background-color: #fff !important",
      "padding: -4px",
      "padding: calc(100vw - 1px)",
      "padding: 1px 2px 3px 4px 5px",
      "border-radius: 4vw",
      "color: red",
      "width: 9999px",
      "display: none",
    ]) {
      expect(renderHtml(`<div style="${style}">x</div>`), style).toBe("<div>x</div>");
    }
    // One refused declaration does not take the others with it.
    expect(renderHtml('<div style="padding: 8px; background: url(https://evil.example/t.png)">x</div>')).toContain('style="padding: 8px"');
  });

  it("gives the text on an opaque tile the theme its background belongs to, and makes the tile hug its content", () => {
    const light = renderHtml('<div style="background: #f6f4ef">x</div>');
    expect(light).toContain('data-theme="light"');
    expect(light).toMatch(/class="[^"]*\bw-fit\b[^"]*\btext-mu-text\b/);
    expect(renderHtml('<div style="background: #1c1c1c">x</div>')).toContain('data-theme="dark"');
    // A see-through tile sits on the memo's own surface, so its text keeps the memo's theme.
    const tint = renderHtml('<div style="background: rgba(0, 0, 0, 0.05); padding: 8px">x</div>');
    expect(tint).not.toMatch(/data-theme|text-mu-text/);
    expect(tint).toMatch(/\bw-fit\b/);
    // The author cannot set the theme by hand.
    expect(renderHtml('<div data-theme="dark">x</div>')).toBe("<div>x</div>");
  });

  it("leaves a picture inside a tile without its own spacing and rounded corners", () => {
    const inside = renderHtml(
      '<div style="background: #fff; padding: 10px"><a href="https://example.com"><img src="https://img.example/a.svg"></a></div>',
    );
    expect(inside).toMatch(/<img[^>]*class="max-w-full"/);
    expect(renderHtml('<div><img src="https://img.example/a.svg"></div>')).toMatch(/<img[^>]*class="[^"]*rounded-mu-lg/);
  });

  it("keeps a highlight, without the author's style or class", () => {
    expect(renderHtml("Buy <mark>milk</mark> today")).toBe("Buy <mark>milk</mark> today");
    expect(renderHtml('<mark class="x" style="background: red" onclick="alert(1)">milk</mark>')).toBe("<mark>milk</mark>");
  });

  it("strips event handlers from rendered HTML", () => {
    const html = renderHtml('<div onclick="alert(1)">a<img src="https://img.example/a.png" onerror="alert(3)"></div>');
    expect(html).not.toMatch(/onclick|onerror|alert/);
    expect(html).toContain("https://img.example/a.png");
  });

  it.each(["embed", "math", "noembed", "noframes", "noscript", "object", "plaintext", "script", "style", "svg", "template", "xmp"])(
    "leaves a fragment containing <%s> for the editor to show as source",
    (tag) => {
      expect(renderHtml(`<div><${tag}>content</${tag}></div>`)).toBeNull();
    },
  );

  it("keeps tel: and sms: link targets and strips script-capable ones", () => {
    const html = renderHtml('<p><a href="tel:+440000000000">phone</a> <a href="sms:+44">text</a> <a href="javascript:alert(1)">x</a></p>');
    expect(html).toContain('href="tel:+440000000000"');
    expect(html).toContain('href="sms:+44"');
    expect(html).not.toMatch(/javascript:/);
  });

  it("opens links in a new tab without leaking the opener", () => {
    expect(renderHtml('<p><a href="https://example.com">x</a></p>')).toMatch(/target="_blank" rel="noopener noreferrer"/);
  });

  it("drops picture sources that would bypass the https-only image rule", () => {
    const html = renderHtml('<picture><source srcset="http://tracker.example/a.png"><img src="https://img.example/a.png"></picture>');
    expect(html).not.toMatch(/<picture|<source|tracker\.example/);
    expect(html).toMatch(/img\.example\/a\.png/);
  });

  it("keeps trusted iframe embeds and falls back to source for missing or untrusted URLs", () => {
    expect(renderHtml('<iframe src="https://www.youtube.com/embed/abc123" title="demo"></iframe>')).toMatch(
      /<iframe[^>]+youtube\.com\/embed\/abc123/,
    );
    expect(renderHtml('<iframe src="https://evil.example/embed/abc123" title="demo"></iframe>')).toBeNull();
    expect(renderHtml("<iframe></iframe>")).toBeNull();
  });

  it("upgrades scheme-relative and uppercase-scheme sources to https", () => {
    const youtube = /<iframe[^>]+src="https:\/\/www\.youtube\.com\/embed\/abc123"/;
    expect(renderHtml('<iframe src="//www.youtube.com/embed/abc123"></iframe>')).toMatch(youtube);
    expect(renderHtml('<iframe src=" HTTPS://www.youtube.com/embed/abc123"></iframe>')).toMatch(youtube);
    expect(renderHtml('<img src="HTTPS://img.example/a.png">')).toContain('src="https://img.example/a.png"');
    expect(renderHtml('<img src="//img.example/a.png">')).toContain('src="https://img.example/a.png"');
    expect(renderHtml('<iframe src="http://www.youtube.com/embed/abc123"></iframe>')).toBeNull();
    expect(renderHtml('<iframe src="//evil.example/embed/abc123"></iframe>')).toBeNull();
  });

  it("renders Bilibili's share snippet as a non-autoplaying, full-width player", () => {
    const html = renderHtml(
      '<iframe src="//player.bilibili.com/player.html?isOutside=true&bvid=BV1xx411c7mD&p=1" scrolling="no" border="0" frameborder="no" framespacing="0" allowfullscreen="true"></iframe>',
    );
    expect(html).toMatch(
      /<iframe[^>]+src="https:\/\/player\.bilibili\.com\/player\.html\?isOutside=true&amp;bvid=BV1xx411c7mD&amp;p=1&amp;autoplay=0"/,
    );
    expect(html).toMatch(/class="[^"]*w-full[^"]*aspect-video/);
    expect(renderHtml('<iframe src="https://player.bilibili.com/player.html?bvid=BV1xx411c7mD&autoplay=1"></iframe>')).toMatch(
      /autoplay=1"/,
    );
    expect(
      renderHtml('<iframe src="https://player.bilibili.com/player.html?bvid=BV1xx411c7mD" width="640" height="360"></iframe>'),
    ).not.toMatch(/aspect-video/);
    expect(renderHtml('<iframe src="//player.bilibili.com.evil.example/player.html?bvid=BV1xx411c7mD"></iframe>')).toBeNull();
    expect(renderHtml('<iframe src="http://player.bilibili.com/player.html?bvid=BV1xx411c7mD"></iframe>')).toBeNull();
  });

  it("keeps the disclosure's open state and the editor's markers for the Markdown between the tags", () => {
    const html = renderHtml("<details open>\n<summary>More <b>info</b></summary>\n\uE000\n</details>");
    expect(html).toMatch(/<details[^>]* open=""/);
    expect(html).toMatch(/<summary[^>]*>More <b>info<\/b><\/summary>/);
    expect(html).toContain("\uE000");
  });

  it("keeps the text of removed wrappers", () => {
    expect(renderHtml("<marquee>\uE001 moving</marquee>")).toBe("\uE001 moving");
  });

  it("keeps only the allowed class names and the span data the tag and mention classes use", () => {
    expect(renderHtml('<span class="tag evil" data-tag="work" aria-label="tag">#work</span>')).toBe(
      '<span class="tag" data-tag="work" aria-label="tag">#work</span>',
    );
    expect(renderHtml('<div class="fixed inset-0" data-x="1" aria-hidden="true">a</div>')).toBe("<div>a</div>");
    expect(renderHtml('<code class="language-ts math-inline">x</code>')).toBe('<code class="language-ts math-inline">x</code>');
  });

  it("keeps heading and footnote ids as written", () => {
    expect(renderHtml('<h2 id="setup">Setup</h2><a href="#fn-1" id="ref-1">1</a>')).toMatch(/id="setup".*href="#fn-1" id="ref-1"/);
  });

  it("makes checkboxes read-only checkboxes", () => {
    expect(renderHtml('<input type="text" checked value="x">')).toMatch(/<input[^>]* type="checkbox"[^>]* disabled=""/);
  });
});

describe("trusted iframe providers", () => {
  it("accepts trusted providers only", () => {
    expect(isTrustedIframeSrc("https://www.youtube.com/embed/abc123")).toBe(true);
    expect(isTrustedIframeSrc("https://www.youtube-nocookie.com/embed/abc123?si=test")).toBe(true);
    expect(isTrustedIframeSrc("https://player.vimeo.com/video/123456")).toBe(true);
    expect(isTrustedIframeSrc("https://open.spotify.com/embed/track/123456")).toBe(true);
    expect(isTrustedIframeSrc("https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/123456")).toBe(true);
    expect(isTrustedIframeSrc("https://www.loom.com/embed/123456")).toBe(true);
    expect(isTrustedIframeSrc("https://www.google.com/maps/embed?pb=test")).toBe(true);
    expect(isTrustedIframeSrc("https://app.diagrams.net/?embed=1")).toBe(true);
    expect(isTrustedIframeSrc("https://www.draw.io/?embed=1")).toBe(true);
    expect(isTrustedIframeSrc("https://player.bilibili.com/player.html?bvid=BV1xx411c7mD&page=1")).toBe(true);
    expect(isTrustedIframeSrc("//player.bilibili.com/player.html?bvid=BV1xx411c7mD")).toBe(false);
    expect(isTrustedIframeSrc("HTTPS://player.bilibili.com/player.html?bvid=BV1xx411c7mD")).toBe(true);
    expect(isTrustedIframeSrc("https://player.bilibili.com.evil.example/player.html?bvid=BV1xx411c7mD")).toBe(false);
    expect(isTrustedIframeSrc("https://player.bilibili.com/video/BV1xx411c7mD")).toBe(false);
    expect(isTrustedIframeSrc("http://player.bilibili.com/player.html?bvid=BV1xx411c7mD")).toBe(false);
    expect(isTrustedIframeSrc("https://evil.example/embed/abc123")).toBe(false);
  });
});

describe("link URL policy", () => {
  const resolve = memoResolveUrl();

  it("keeps links to web pages and to other apps, and drops the script-capable schemes", () => {
    expect(resolve("/notes", "link")).toBe("/notes");
    expect(resolve("https://example.com/a", "link")).toBe("https://example.com/a");
    expect(resolve("obsidian://open?vault=notes", "link")).toBe("obsidian://open?vault=notes");
    expect(resolve("slack://channel?team=T123", "link")).toBe("slack://channel?team=T123");
    expect(resolve("sms:+44", "link")).toBe("sms:+44");
    expect(resolve("javascript:alert(1)", "link")).toBeNull();
    expect(resolve("JaVaScRiPt:alert(1)", "link")).toBeNull();
    expect(resolve("java\tscript:alert(1)", "link")).toBeNull();
    expect(resolve("java\nscript:alert(1)", "link")).toBeNull();
    expect(resolve("\u0001javascript:alert(1)", "link")).toBeNull();
    expect(resolve("data:text/html,<script>alert(1)</script>", "link")).toBeNull();
  });

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "java\tscript:alert(1)",
    "java\nscript:alert(1)",
    "\u0001javascript:alert(1)",
    "data:text/html,x",
    "vbscript:msgbox(1)",
    "livescript:alert(1)",
    "mocha:alert(1)",
  ])("strips unsafe raw HTML link targets: %s", (url) => {
    const element = document.createElement("a");
    element.setAttribute("href", url);
    element.textContent = "unsafe";
    const tree = document.createDocumentFragment();
    tree.append(element);
    const sanitized = sanitizeMemoHtml(tree);
    expect(sanitized?.querySelector("a")?.hasAttribute("href")).toBe(false);
    expect(resolve(url, "link")).toBeNull();
  });

  it("keeps a custom-scheme anchor's href in raw HTML", () => {
    expect(renderHtml('<p><a href="obsidian://open?vault=notes">notes</a></p>')).toContain('href="obsidian://open?vault=notes"');
    expect(renderHtml('<p><a href="javascript:alert(1)">x</a></p>')).not.toContain("javascript:");
  });
});

describe("image URL policy", () => {
  const resolve = memoResolveUrl([create(AttachmentSchema, { name: "attachments/photo", filename: "photo.png", type: "image/png" })]);

  it("loads images the memo names from relative or https URLs only", () => {
    expect(resolve("/assets/a.png", "image")).toBe("/assets/a.png");
    expect(resolve("https://img.example/a.png", "image")).toBe("https://img.example/a.png");
    expect(resolve("http://tracker.example/a.png", "image")).toBeNull();
    expect(resolve("javascript:alert(1)", "image")).toBeNull();
    expect(resolve("obsidian://open?vault=notes", "image")).toBeNull();
    expect(renderHtml('<img src="obsidian://open?vault=notes">')).not.toContain("obsidian:");
  });

  it("resolves a managed attachment image to the instance's own URL, even over plain http", () => {
    expect(window.location.protocol).toBe("http:");
    expect(resolve("/file/attachments/photo", "image")).toBe(`${window.location.origin}/file/attachments/photo/photo.png`);
  });
});
