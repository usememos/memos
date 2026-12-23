// Offline mode in browsers Playwright cannot drive with a service worker: Safari, iOS Safari
// and Firefox. Serves the built app the way a reverse proxy would, with a switch that cuts
// the network, puts `driver.js` into the page, and prints what the driver reports. The page
// then walks the core offline flows by itself in whatever browser opens it. See README.md.
//
//   node tests/offline/cross-browser/server.mjs <dist> <api port> <app port> <control port> [--suspend] [--standalone-only]
//
// --suspend adds a step that needs a hand: when the terminal says so, put the browser in the
// background for a while (on a phone, go to the home screen), then call /release on the
// control port and bring it back. --standalone-only makes the walk wait until the page runs
// as an installed app, so it can be added to the home screen from the browser first.

import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { extname, join } from "node:path";

const [dist, apiPort, appPort, controlPort, ...flags] = process.argv.slice(2);
const options = { suspend: flags.includes("--suspend"), standaloneOnly: flags.includes("--standalone-only") };
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
};
const driver = readFileSync(new URL("./driver.js", import.meta.url), "utf8");
let mode = "up"; // up | api-down | all-down | lost-reply
// Requests that reached the server and were never answered, in "lost-reply" mode.
const held = new Set();
let swBump = "";
let step = "0"; // where the driver is in its walk; kept here because signing out clears the browser's storage
const isApi = (path) => /^\/(api|memos\.api\.|file\/|healthz)/.test(path);

createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  if (mode === "all-down" || (mode === "api-down" && isApi(path))) return void req.socket.destroy();
  if (isApi(path)) {
    // The server does the work; the answer never comes back, and the connection stays open
    // until it is cut. This is what a page suspended in the middle of a request lives through.
    const lost = mode === "lost-reply" && /MemoService\/CreateMemo/.test(path);
    if (lost) {
      held.add(req.socket);
      req.socket.on("close", () => held.delete(req.socket));
    }
    const upstream = httpRequest(
      { host: "127.0.0.1", port: apiPort, path: req.url, method: req.method, headers: { ...req.headers, host: `localhost:${apiPort}` } },
      (answer) => {
        if (lost) return void answer.resume();
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", () => res.socket?.destroy());
    req.pipe(upstream);
    return;
  }
  let file = join(dist, path);
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(dist, "index.html");
  let body = readFileSync(file);
  const headers = { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" };
  if (file.endsWith("index.html"))
    body = Buffer.from(
      body.toString("utf8").replace("</head>", `<script>window.__CONTROL__="http://localhost:${controlPort}";\n${driver}</script></head>`),
    );
  if (file.endsWith("sw.js")) body = Buffer.concat([body, Buffer.from(swBump)]);
  res.writeHead(200, headers);
  res.end(body);
}).listen(appPort, "0.0.0.0");

createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  res.setHeader("access-control-allow-origin", "*");
  if (url.pathname === "/mode") {
    mode = url.searchParams.get("set") ?? mode;
    return void res.end(mode);
  }
  if (url.pathname === "/options") return void res.end(JSON.stringify(options));
  if (url.pathname === "/release") {
    // Cut what was held, as a suspended page's connections are cut, and answer again.
    for (const socket of held) socket.destroy();
    held.clear();
    mode = "up";
    return void res.end("released");
  }
  if (url.pathname === "/step") {
    step = url.searchParams.get("set") ?? step;
    return void res.end(step);
  }
  if (url.pathname === "/bump-sw") {
    swBump = `\n// new build ${Date.now()}\n`;
    return void res.end("bumped");
  }
  if (url.pathname === "/report") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const { step: name, ok, detail, agent } = JSON.parse(body);
      if (name === "0 environment") console.log(agent);
      console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `  -- ${detail}` : ""}`);
      res.end("ok");
      if (name === "done" || !ok) process.exit(ok ? 0 : 1);
    });
    return;
  }
  res.end("?");
}).listen(controlPort, "0.0.0.0");
