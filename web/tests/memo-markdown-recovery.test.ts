import type { Decoration, Editor } from "@usememos/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.doUnmock("@pierre/highlights");
  vi.doUnmock("@/lib/sanitized-html");
  vi.doUnmock("katex");
});

describe("memo-markdown on-demand loader recovery", () => {
  it("recovers memoSanitizeHtml after a failed dynamic import", async () => {
    vi.doMock("@/lib/sanitized-html", () => Promise.reject(new Error("Failed to fetch dynamically imported module")));
    const { memoSanitizeHtml } = await import("@/lib/memo-markdown");

    const makeFragment = () => {
      const template = document.createElement("template");
      template.innerHTML = "<details><summary>Info</summary>Body</details>";
      return template.content;
    };

    const ctx = { editor: {} as Editor, kind: "block" as const };
    await expect(memoSanitizeHtml(makeFragment(), ctx)).rejects.toThrow();

    vi.doUnmock("@/lib/sanitized-html");
    const sanitized = await memoSanitizeHtml(makeFragment(), ctx);
    expect(sanitized).not.toBeNull();
    const container = document.createElement("div");
    if (sanitized) container.append(sanitized);
    expect(container.innerHTML).toContain("<details");
  });

  it("recovers KaTeX math rendering and removes failed stylesheet links after a failed dynamic import", async () => {
    vi.doMock("katex", () => Promise.reject(new Error("Failed to fetch dynamically imported module")));
    const failedStylesheet = document.createElement("link");
    failedStylesheet.rel = "stylesheet";
    failedStylesheet.href = "/assets/katex-Bv5fr4tV.css";
    document.head.append(failedStylesheet);
    const { memoExtensions } = await import("@/lib/memo-markdown");
    const mathExt = memoExtensions().find((extension) => extension.name === "math");
    const renderView = mathExt?.views?.math;
    expect(renderView).toBeTypeOf("function");

    const fakeEditor = { root: document.createElement("div") } as unknown as Editor;
    const firstEl = document.createElement("span");
    await expect(renderView!("$x^2$", firstEl, "inline", { editor: fakeEditor })).rejects.toThrow();
    expect(failedStylesheet.isConnected).toBe(false);

    vi.doUnmock("katex");
    const secondEl = document.createElement("span");
    await renderView!("$x^2$", secondEl, "inline", { editor: fakeEditor });
    expect(secondEl.querySelector(".katex")).not.toBeNull();
  });

  it("redecorates mounted editors on reconnect after a failed code highlighter load", async () => {
    let importAttempts = 0;
    let failAttempt!: (reason: Error) => void;
    vi.doMock("@pierre/highlights", () => {
      importAttempts++;
      return new Promise((_, reject) => {
        failAttempt = reject;
      });
    });
    const { reportReachable, reportUnreachable } = await import("@/lib/offline/reachability");
    const { memoExtensions } = await import("@/lib/memo-markdown");

    const ext = memoExtensions().find((extension) => extension.name === "codeHighlight");
    expect(ext?.onCreate).toBeTypeOf("function");
    expect(ext?.codeDecorations).toBeTypeOf("function");

    const code = "const value = 1;";
    let latestRanges: readonly Decoration[] = [];
    const redecorate = vi.fn(() => {
      latestRanges = ext!.codeDecorations!({ text: code, language: "ts" } as never);
    });
    const fakeEditor = { redecorate } as unknown as Editor;
    const dispose = ext!.onCreate!({ editor: fakeEditor } as never);

    reportUnreachable();
    latestRanges = ext!.codeDecorations!({ text: code, language: "ts" } as never);
    expect(latestRanges).toEqual([]);
    await vi.waitFor(() => expect(importAttempts).toBe(1));
    failAttempt(new Error("Failed to fetch dynamically imported module"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(redecorate).not.toHaveBeenCalled();
    // Repeated offline renders stay plain without triggering another dynamic import.
    expect(ext!.codeDecorations!({ text: code, language: "ts" } as never)).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(importAttempts).toBe(1);

    vi.doUnmock("@pierre/highlights");
    reportReachable();
    await vi.waitFor(() => {
      expect(latestRanges.length).toBeGreaterThan(0);
      expect(latestRanges[0]).toMatchObject({ from: 0, class: "memos-code-token" });
    });

    // Once recovered, later reconnects do not trigger redundant redecorations.
    redecorate.mockClear();
    reportUnreachable();
    reportReachable();
    expect(redecorate).not.toHaveBeenCalled();

    if (typeof dispose === "function") dispose();
  });

  it("refreshes failed HTML and math views in mounted editors when reachability returns", async () => {
    vi.doMock("@/lib/sanitized-html", () => Promise.reject(new Error("Failed to fetch dynamically imported module")));
    vi.doMock("katex", () => Promise.reject(new Error("Failed to fetch dynamically imported module")));
    const { reportReachable, reportUnreachable } = await import("@/lib/offline/reachability");
    const { memoExtensions, memoSanitizeHtml } = await import("@/lib/memo-markdown");

    const extensions = memoExtensions();
    const codeExt = extensions.find((extension) => extension.name === "codeHighlight");
    const mathExt = extensions.find((extension) => extension.name === "math");
    const refreshViews = vi.fn();
    const fakeEditor = {
      root: document.createElement("div"),
      redecorate: vi.fn(),
      refreshViews,
    } as unknown as Editor;
    const dispose = codeExt!.onCreate!({ editor: fakeEditor } as never);

    reportUnreachable();
    const template = document.createElement("template");
    template.innerHTML = "<details><summary>Info</summary>Body</details>";
    await expect(memoSanitizeHtml(template.content, { editor: fakeEditor, kind: "block" })).rejects.toThrow();
    await expect(mathExt!.views!.math!("$x^2$", document.createElement("span"), "inline", { editor: fakeEditor })).rejects.toThrow();
    expect(refreshViews).not.toHaveBeenCalled();

    reportReachable();
    expect(refreshViews).toHaveBeenCalledWith("html");
    expect(refreshViews).toHaveBeenCalledWith("math");

    // Once refreshed, later reconnects do not refresh again unless another load fails.
    refreshViews.mockClear();
    reportUnreachable();
    reportReachable();
    expect(refreshViews).not.toHaveBeenCalled();

    if (typeof dispose === "function") dispose();
  });
});
