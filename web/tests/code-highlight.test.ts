import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  vi.doUnmock("@pierre/highlights");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("code highlighting", () => {
  it("leaves plain text undecorated and loads normalized language aliases on demand", async () => {
    const { highlightLoadedCode, loadHighlighter } = await import("@/lib/code-highlight");
    expect(highlightLoadedCode("const value = 1;", "js")).toBeUndefined();
    for (const language of ["", "plain", "plaintext", "text", "txt"]) {
      expect(highlightLoadedCode("<script>&</script>", language)).toEqual([]);
    }
    await loadHighlighter(" JS ");
    const ranges = highlightLoadedCode("const value = 1;", "js");
    expect(ranges?.[0]).toMatchObject({ from: 0, class: "memos-code-token" });
    expect(ranges?.[0].attributes?.style).toContain("light-dark(");
  });

  it("uses source UTF-16 offsets across Unicode, CRLF and multiline tokens", async () => {
    const { highlightLoadedCode, loadHighlighter } = await import("@/lib/code-highlight");
    await loadHighlighter("typescript");
    const code = 'const emoji = "😀中文";\r\n/* first\nsecond */\nconst tail = 2;';
    const ranges = highlightLoadedCode(code, "typescript") ?? [];
    const slices = ranges.map(({ from, to }) => code.slice(from, to));
    expect(slices).toContain('"😀中文"');
    expect(slices).toContain("/* first");
    expect(slices).toContain("second */");
    expect(ranges.find(({ from }) => from === code.lastIndexOf("const"))?.class).toBe("memos-code-token");
    expect(ranges.every(({ from, to }) => from >= 0 && to > from && to <= code.length)).toBe(true);
  });

  it("leaves ordinary text and structural punctuation to the editor's foreground", async () => {
    const { highlightLoadedCode, loadHighlighter } = await import("@/lib/code-highlight");
    await loadHighlighter("js");
    const code = 'const message = "hello";';
    const ranges = highlightLoadedCode(code, "js") ?? [];
    expect(ranges.map(({ from, to }) => code.slice(from, to))).toEqual(["const ", '"hello"']);
  });

  it("highlights Visual Basic under its common fence names", async () => {
    const { highlightLoadedCode, loadHighlighter } = await import("@/lib/code-highlight");
    const code = "Dim total As Integer = 42";
    for (const language of ["vb", "vbnet"]) {
      await loadHighlighter(language);
      const tokens = (highlightLoadedCode(code, language) ?? []).map(({ from, to }) => code.slice(from, to).trim());
      expect(tokens).toContain("Dim");
    }
  });

  it("leaves unsupported languages plain even after reconnecting", async () => {
    const { reportReachable, reportUnreachable } = await import("@/lib/offline/reachability");
    const { highlightLoadedCode, loadHighlighter } = await import("@/lib/code-highlight");
    expect(await loadHighlighter("brainfuck")).toBe(true);
    expect(highlightLoadedCode("++[>++<-]", "brainfuck")).toEqual([]);
    expect(await loadHighlighter("not-a-language")).toBe(true);
    expect(highlightLoadedCode("<script>&</script>", "not-a-language")).toEqual([]);

    reportUnreachable();
    reportReachable();
    expect(highlightLoadedCode("<script>&</script>", "not-a-language")).toEqual([]);
  });

  it("keeps plain code when the Wasm module cannot initialize", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 200 })));
    vi.doMock("@pierre/highlights", () => {
      throw new Error("WebAssembly unavailable");
    });
    const { highlightLoadedCode, loadHighlighter, onHighlighterRecovery } = await import("@/lib/code-highlight");
    const recoveries = vi.fn(() => {
      void loadHighlighter("js");
    });
    onHighlighterRecovery(recoveries);

    expect(await loadHighlighter("js")).toBe(false);
    expect(highlightLoadedCode("const value = 1;", "js")).toEqual([]);
    // Other languages also stay plain without re-attempting the failed engine until recovery.
    expect(highlightLoadedCode("const value = 1;", "typescript")).toEqual([]);

    // Online retries are bounded and stop permanently when Wasm keeps failing.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(recoveries).toHaveBeenCalledTimes(2);
    expect(highlightLoadedCode("const value = 1;", "js")).toEqual([]);
  });

  it("schedules a bounded recovery when the engine fails while the server still answers", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 200 })));
    vi.doMock("@pierre/highlights", () => {
      throw new Error("Failed to fetch dynamically imported module");
    });
    const { highlightLoadedCode, loadHighlighter, onHighlighterRecovery } = await import("@/lib/code-highlight");
    const recovered = vi.fn();
    onHighlighterRecovery(recovered);

    expect(await loadHighlighter("typescript")).toBe(false);
    expect(highlightLoadedCode("const value = 1;", "typescript")).toEqual([]);

    vi.doUnmock("@pierre/highlights");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(recovered).toHaveBeenCalledTimes(1);
    expect(highlightLoadedCode("const value = 1;", "typescript")).toBeUndefined();
    expect(await loadHighlighter("typescript")).toBe(true);
    expect(highlightLoadedCode("const value = 1;", "typescript")?.[0]).toMatchObject({
      from: 0,
      class: "memos-code-token",
    });
  });

  it("recovers on direct retry without leaving earlier failed languages stranded", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 200 })));
    vi.doMock("@pierre/highlights", () => {
      throw new Error("Failed to fetch dynamically imported module");
    });
    const { highlightLoadedCode, loadHighlighter } = await import("@/lib/code-highlight");

    expect(await loadHighlighter("typescript")).toBe(false);
    expect(highlightLoadedCode("const value = 1;", "typescript")).toEqual([]);

    vi.doUnmock("@pierre/highlights");
    // Loading another language directly without an offline->online transition clears the engine failure.
    expect(await loadHighlighter("js")).toBe(true);
    expect(highlightLoadedCode("const value = 1;", "js")?.[0]).toMatchObject({
      from: 0,
      class: "memos-code-token",
    });
    expect(highlightLoadedCode("const value = 1;", "typescript")).toBeUndefined();
    expect(await loadHighlighter("typescript")).toBe(true);
    expect(highlightLoadedCode("const value = 1;", "typescript")?.[0]).toMatchObject({
      from: 0,
      class: "memos-code-token",
    });
  });

  it("bypasses an unsettled pre-reconnect load and retries it once the server is reachable", async () => {
    let rejectFirst!: (reason: Error) => void;
    vi.doMock(
      "@pierre/highlights",
      () =>
        new Promise((_, reject) => {
          rejectFirst = reject;
        }),
    );
    const { reportReachable, reportUnreachable } = await import("@/lib/offline/reachability");
    const { highlightLoadedCode, loadHighlighter } = await import("@/lib/code-highlight");

    reportUnreachable();
    const pending = loadHighlighter("typescript");
    await vi.waitFor(() => expect(rejectFirst).toBeTypeOf("function"));

    vi.doUnmock("@pierre/highlights");
    reportReachable();
    // A caller after reconnect must not stall behind the unsettled pre-reconnect attempt.
    expect(await loadHighlighter("js")).toBe(true);
    expect(highlightLoadedCode("const value = 1;", "js")?.[0]).toMatchObject({
      from: 0,
      class: "memos-code-token",
    });

    rejectFirst(new Error("Failed to fetch dynamically imported module"));
    expect(await pending).toBe(true);
    expect(highlightLoadedCode("const value = 1;", "typescript")?.[0]).toMatchObject({
      from: 0,
      class: "memos-code-token",
    });
  });

  it("probes reachability when the engine fails while online so a silent outage recovers", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("network down"));
    vi.stubGlobal("fetch", fetchMock);
    vi.doMock("@pierre/highlights", () => {
      throw new Error("Failed to fetch dynamically imported module");
    });
    const { getReachability, reportReachable } = await import("@/lib/offline/reachability");
    const { highlightLoadedCode, loadHighlighter } = await import("@/lib/code-highlight");

    expect(getReachability()).toBe("online");
    expect(await loadHighlighter("typescript")).toBe(false);
    await vi.waitFor(() => expect(getReachability()).toBe("unreachable"));

    vi.doUnmock("@pierre/highlights");
    reportReachable();
    expect(highlightLoadedCode("const value = 1;", "typescript")).toBeUndefined();
    expect(await loadHighlighter("typescript")).toBe(true);
    expect(highlightLoadedCode("const value = 1;", "typescript")?.[0]).toMatchObject({
      from: 0,
      class: "memos-code-token",
    });
  });

  it("keeps plain code when light-dark colors are unavailable", async () => {
    vi.stubGlobal("CSS", { supports: () => false });
    const { highlightLoadedCode, loadHighlighter } = await import("@/lib/code-highlight");
    expect(await loadHighlighter("js")).toBe(true);
    expect(highlightLoadedCode("const value = 1;", "js")).toEqual([]);
  });
});
