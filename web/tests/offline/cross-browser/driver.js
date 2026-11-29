// Walks the core offline flows inside whatever browser opened the page, and reports each
// result. Its place in the walk is kept by the harness server, because the walk reloads the
// page and signing out clears the browser's storage.
(() => {
  const CONTROL = window.__CONTROL__;
  const USER = "offline",
    PASS = "offline-check-Password-1";
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const OPTIONS = { suspend: false, standaloneOnly: false };
  // Whether the page runs as an app installed to the home screen or the dock, not in a browser tab.
  const STANDALONE = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
  // One beat a second. A long gap between two beats is a page that was frozen in between.
  const beats = [Date.now()];
  setInterval(() => beats.push(Date.now()), 1000);
  const report = (step, ok, detail = "") =>
    fetch(`${CONTROL}/report`, {
      method: "POST",
      body: JSON.stringify({ step, ok, detail: String(detail), agent: navigator.userAgent, at: new Date().toISOString() }),
    }).catch(() => undefined);
  const setMode = (mode) => fetch(`${CONTROL}/mode?set=${mode}`).then((r) => r.text());
  const waitFor = async (what, check, timeout = 30000) => {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
      try {
        last = await check();
        if (last) return last;
      } catch (error) {
        last = `threw ${error}`;
      }
      await sleep(200);
    }
    throw new Error(`timed out waiting for: ${what} (last: ${JSON.stringify(last)})`);
  };
  const setStep = (step) => fetch(`${CONTROL}/step?set=${step}`).then((r) => r.text());
  const go = async (step) => {
    await setStep(step);
    location.reload();
    return new Promise(() => undefined);
  };
  const composer = () => document.querySelector(".memo-editor-root[contenteditable='true']");
  const card = (text) => [...document.querySelectorAll("article")].find((article) => article.textContent.includes(text));
  const button = (label, root = document) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
  const accountRow = () => document.querySelector("footer button[aria-label^='Account']");
  // On a phone the account row is in the navigation drawer, so the drawer is opened to reach it.
  const showAccountRow = async () => {
    if (accountRow()) return accountRow();
    document.querySelector("[data-mobile-navigation-trigger]")?.click();
    return waitFor("account row", accountRow, 5000);
  };
  // The status is in the sidebar on a wide screen and in the header on a phone.
  const unreachable = async () => Boolean(document.querySelector("[data-sync-status='offline']"));
  const reachable = async () => !(await unreachable());
  const fill = (input, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const db = () =>
    new Promise((done, fail) => {
      const r = indexedDB.open("memos-offline");
      r.onsuccess = () => done(r.result);
      r.onerror = () => fail(r.error);
    });
  const count = async (store) => {
    const d = await db();
    try {
      return await new Promise((done) => {
        const r = d.transaction(store).objectStore(store).count();
        r.onsuccess = () => done(r.result);
      });
    } finally {
      d.close();
    }
  };
  const serverMemos = async (text) => {
    const response = await fetch("/api/memos?pageSize=200", {
      headers: { authorization: `Bearer ${localStorage.getItem("memos_access_token")}` },
    });
    return ((await response.json()).memos ?? []).filter((memo) => memo.content.includes(text));
  };
  const write = async (text, file) => {
    const editor = await waitFor("composer", composer);
    // Put the caret in the editor and insert the text as typing would. Browsers differ in
    // what a script may do here, so three ways are tried and the one that worked is reported.
    const place = () => {
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    };
    const has = () => composer().textContent.includes(text);
    place();
    let how = "execCommand";
    document.execCommand("insertText", false, text);
    await sleep(300);
    if (!has()) {
      how = "beforeinput";
      place();
      editor.dispatchEvent(
        new InputEvent("beforeinput", { inputType: "insertText", data: text, bubbles: true, cancelable: true, composed: true }),
      );
      await sleep(300);
    }
    if (!has()) {
      how = "paste";
      place();
      const clipboard = new DataTransfer();
      clipboard.setData("text/plain", text);
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
      await sleep(300);
    }
    if (how !== "execCommand") await report(`note: text entered by ${how}`, true, `focus=${document.hasFocus()}`);
    if (file) {
      const input = document.querySelector("input[type='file']");
      const transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(500);
    }
    await waitFor("text in composer", () => composer().textContent.includes(text));
    await sleep(400);
    const save = await waitFor("Save button", () => button("Save"));
    save.click();
    await waitFor(`card "${text}"`, () => card(text));
  };
  const picture = () =>
    new Promise((done) => {
      const canvas = document.createElement("canvas");
      canvas.width = 200;
      canvas.height = 100;
      const context = canvas.getContext("2d");
      context.fillStyle = "#2f6f9f";
      context.fillRect(0, 0, 200, 100);
      canvas.toBlob((blob) => done(new File([blob], "picture.png", { type: "image/png" })), "image/png");
    });
  const shown = (text) => {
    const image = card(text)?.querySelector("img");
    return image && image.naturalWidth > 0 ? image : undefined;
  };

  const steps = {
    async 0() {
      // Start clean, whatever an earlier walk left in this browser.
      for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
      for (const name of await caches.keys()) await caches.delete(name);
      // Only a finished deletion counts. While it is blocked it is still under way.
      await new Promise((done, fail) => {
        const request = indexedDB.deleteDatabase("memos-offline");
        request.onsuccess = done;
        request.onerror = () => fail(request.error);
      });
      localStorage.clear();
      localStorage.setItem("memos-locale", "en");
      localStorage.setItem(`memos-welcome-guide-dismissed:users/${USER}`, "1");
      await setMode("up");
      await report(
        "0 environment",
        true,
        `secure=${window.isSecureContext} serviceWorker=${"serviceWorker" in navigator} locks=${"locks" in navigator} width=${innerWidth} installed=${STANDALONE}`,
      );
      return go(1);
    },
    async 1() {
      // A new instance sends its first visitor to the sign-up page once it knows it has no user.
      await waitFor("sign-up page", () => /signup/.test(location.pathname) && document.querySelector("input[autocomplete='username']"));
      const username = document.querySelector("input[autocomplete='username']");
      fill(username, USER);
      fill(document.querySelector("input[type='password']"), PASS);
      document.querySelector("button[type='submit']").click();
      await waitFor("composer after sign-up", composer);
      await sleep(1500);
      document.querySelector("[role='dialog']") && document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await write("Online first");
      await waitFor("memo on the server", async () => (await serverMemos("Online first")).length === 1);
      await report("1 sign up and write online", true);
      await waitFor(
        "service worker in control with the app cached",
        async () => {
          if (!navigator.serviceWorker.controller) return false;
          const shell = (await caches.keys()).find((name) => name.startsWith("memos-shell-"));
          return shell ? Boolean(await (await caches.open(shell)).match("/index.html")) : false;
        },
        60000,
      );
      await waitFor("timeline and account kept", async () => (await count("views")) > 0 && (await count("snapshots")) >= 2);
      await report("1 app installed and reading copy written", true, `views=${await count("views")} snapshots=${await count("snapshots")}`);
      await setMode("all-down");
      return go(2);
    },
    async 2() {
      // The page is here at all only because the service worker served it: the network is cut.
      await waitFor("composer with no network", composer);
      await waitFor("kept timeline", () => card("Online first"));
      await waitFor("account row says unreachable", unreachable);
      await report("2 starts with no network as the user, with the timeline", true);
      await write("Written offline");
      await waitFor("memo in the outbox", async () => (await count("outbox")) === 1);
      await report("2 memo written with no network is kept", true);
      // The status says so in words, and the memo carries the mark whose words open on a tap.
      const status = document.querySelector("[data-sync-status='offline']");
      if (!/Offline/.test(status.textContent) || !/1 waiting/.test(status.textContent))
        throw new Error(`status reads "${status.textContent}"`);
      const mark = await waitFor("mark on the waiting memo", () => card("Written offline").querySelector("[data-sync-state='waiting']"));
      mark.click();
      await waitFor("the mark's words", () => document.body.textContent.includes("Saved on this device"));
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await report("2 status reads Offline with the count, and the memo's mark explains itself", true, status.textContent);
      return go(3);
    },
    async 3() {
      await waitFor("unsent memo after a reload", () => card("Written offline"));
      if ((await count("outbox")) !== 1) throw new Error("outbox lost the memo over a reload");
      await setMode("up");
      await waitFor("outbox drained", async () => (await count("outbox")) === 0, 90000);
      await waitFor("back-online confirmation", () => document.body.textContent.includes("Back online. 1 synced."), 10000);
      if (document.querySelector("[data-sync-status]")) throw new Error("the status is still showing after everything synced");
      await report("3 back online is confirmed once, and the status clears", true);
      const sent = await serverMemos("Written offline");
      if (sent.length !== 1) throw new Error(`expected one memo on the server, found ${sent.length}`);
      await report("3 unsent memo survives a reload and is created exactly once", true);

      await waitFor("reachable again", reachable, 60000);
      await setMode("api-down");
      await write("Server down");
      await waitFor("queued while the browser reports online", async () => (await count("outbox")) === 1 && (await unreachable()));
      const online = navigator.onLine;
      await setMode("up");
      await waitFor("outbox drained", async () => (await count("outbox")) === 0, 90000);
      if ((await serverMemos("Server down")).length !== 1) throw new Error("server-down memo not created once");
      await report("3 a server that gives no answer is treated as unreachable", true, `navigator.onLine=${online}`);

      await write("With picture", await picture());
      await waitFor("outbox drained", async () => (await count("outbox")) === 0, 90000);
      const [memo] = await serverMemos("With picture");
      if (!memo || memo.attachments.length !== 1) throw new Error("picture memo not created with one attachment");
      await report("3 memo with a file is sent with its attachment", true);
      return go(4);
    },
    async 4() {
      await waitFor("picture from the server", () => {
        const image = shown("With picture");
        return image && !image.src.startsWith("blob:");
      });
      await waitFor(
        "picture kept by the service worker",
        async () => (await caches.has("memos-images")) && (await (await caches.open("memos-images")).keys()).length > 0,
      );
      await setMode("all-down");
      return go(5);
    },
    async 5() {
      await waitFor("picture with no network", () => shown("With picture"));
      await report("5 a picture seen before shows with no network", true);
      await setMode("up");
      await waitFor("reachable again", reachable, 60000);
      await fetch(`${CONTROL}/bump-sw`);
      window.__notReloaded = true;
      const registration = await navigator.serviceWorker.getRegistration();
      await registration.update();
      await waitFor("new worker waiting", () => Boolean(registration.waiting), 60000);
      await waitFor("reload offered", () => Boolean(document.querySelector("[data-app-update]")));
      await sleep(1500);
      if (!window.__notReloaded || !registration.waiting) throw new Error("the page switched versions without being asked");
      await report("5 a new version waits and is offered", true);
      await setStep(6);
      document.querySelector("[data-app-update]").click();
      return new Promise(() => undefined);
    },
    async 6() {
      await waitFor("composer after the update", composer);
      await waitFor("new worker in control", async () => {
        const r = await navigator.serviceWorker.getRegistration();
        return r && !r.waiting && Boolean(navigator.serviceWorker.controller);
      });
      await report("6 the new version takes over when the reload is accepted", true);

      // Everything a script can write is thrown away, as a browser does to a site left
      // unvisited for days: the worker, its caches, the database and local storage.
      for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
      for (const name of await caches.keys()) await caches.delete(name);
      // Only a finished deletion counts. While it is blocked it is still under way.
      await new Promise((done, fail) => {
        const request = indexedDB.deleteDatabase("memos-offline");
        request.onsuccess = done;
        request.onerror = () => fail(request.error);
      });
      localStorage.clear();
      // The walk's own two settings, which are not the app's to keep.
      localStorage.setItem("memos-locale", "en");
      localStorage.setItem(`memos-welcome-guide-dismissed:users/${USER}`, "1");
      return go(7);
    },
    async 7() {
      // The next visit is an ordinary start: still signed in, from the session cookie.
      await waitFor("composer after the storage was thrown away", composer);
      if (document.querySelector("input[autocomplete='username']")) throw new Error("the app asked to sign in again");
      await waitFor("kept memos shown again", () => card("With picture"));
      await waitFor(
        "the app installed again",
        async () => {
          if (!navigator.serviceWorker.controller) return false;
          const shell = (await caches.keys()).find((name) => name.startsWith("memos-shell-"));
          return shell ? Boolean(await (await caches.open(shell)).match("/index.html")) : false;
        },
        60000,
      );
      await waitFor("reading copy written again", async () => (await count("views")) > 0 && (await count("snapshots")) >= 2);
      await report("7 after its storage is thrown away the app starts signed in and installs itself again", true);

      if (OPTIONS.suspend) {
        // The server makes the memo and its answer is lost with the connection still open.
        // The person at the terminal now puts the browser in the background, so the page is
        // suspended in the middle of the request, and brings it back after cutting the line.
        await setMode("lost-reply");
        await write("Interrupted mid-sync");
        await waitFor("the memo's request reached the server", async () => (await serverMemos("Interrupted mid-sync")).length === 1, 20000);
        const before = beats.length;
        await report("suspend: ready", true, "put the browser in the background now, then call /release and bring it back");
        await waitFor("outbox drained after the suspension", async () => (await count("outbox")) === 0, 600000);
        const gap = Math.round(
          Math.max(...beats.slice(before).map((beat, index, all) => (index === 0 ? 0 : beat - all[index - 1]))) / 1000,
        );
        const made = (await serverMemos("Interrupted mid-sync")).length;
        if (made !== 1) throw new Error(`expected one memo on the server, found ${made}`);
        await report("7 a memo interrupted mid-sync by a suspended page is created exactly once", true, `page was frozen for ${gap}s`);
      }

      // Signing out loads the sign-in page afresh, so the walk continues there.
      await setStep(8);
      (await showAccountRow()).click();
      (await waitFor("Sign out", () => button("Sign out"))).click();
      return new Promise(() => undefined);
    },
    async 8() {
      await waitFor("sign-in page", () => document.querySelector("input[autocomplete='username']"));
      await waitFor(
        "nothing kept",
        async () => (await count("views")) === 0 && (await count("snapshots")) === 0 && !(await caches.has("memos-images")),
      );
      if ((await count("outbox")) !== 0) throw new Error("outbox not empty after sign-out");
      await report("6 signing out leaves no reading copy and no image cache", true);
      // Leave this browser as it was found.
      for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
      for (const name of await caches.keys()) await caches.delete(name);
      indexedDB.deleteDatabase("memos-offline");
      localStorage.clear();
      await setStep("done");
      await report("done", true);
      document.title = "offline check: done";
    },
  };

  window.addEventListener("load", async () => {
    const step = await fetch(`${CONTROL}/step`).then((r) => r.text());
    if (step === "done") return;
    Object.assign(OPTIONS, await fetch(`${CONTROL}/options`).then((r) => r.json()));
    // Asked to walk only as an installed app: in the browser, the page waits to be added to the home screen.
    if (OPTIONS.standaloneOnly && !STANDALONE) return;
    try {
      await steps[step]();
    } catch (error) {
      await setMode("up").catch(() => undefined);
      await report(
        `step ${step} FAILED`,
        false,
        `${error?.message ?? error} | url=${location.pathname} | page=${document.body.innerText.replace(/\s+/g, " ").slice(0, 300)}`,
      );
      await setStep("done");
    }
  });
})();
