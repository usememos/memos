# Offline mode in Safari, iOS Safari and Firefox

Playwright drives a service worker only in Chromium, so `pnpm test:offline` says nothing about other browsers. This harness
does: it serves the built app with a script in the page, and the page walks the core offline flows by itself in whatever
browser opens it. It needs no browser driver and no automation permission.

From `web/`, with the app built (`pnpm build`) and a memos server on an empty data directory:

```bash
go run -buildvcs=true ../cmd/memos --port 3086 --data "$(mktemp -d)"
```

```bash
node tests/offline/cross-browser/server.mjs dist 3086 3080 3081
```

Then open `http://localhost:3080/` in the browser to check, in a window that stays in front: a background tab is throttled
and the walk stalls. The terminal prints each step as it passes and exits when the walk ends. For the iOS Simulator:
`xcrun simctl openurl booted http://localhost:3080/`.

Start both servers again for each browser: the walk signs up the instance's first user. Use a new app port if a browser has
already walked on that port and failed, or its old service worker serves the old page. A finished walk removes what it stored.

Two options cover what a phone does to a web app:

- `--suspend` adds a step that needs a hand. When the terminal prints `suspend: ready`, put the browser in the background (on a
  phone, go to the home screen) for half a minute, open `http://localhost:3081/release` from the computer, then bring the
  browser back. The step passes when the memo that was mid-sync exists exactly once, and reports how long the page was frozen.
- `--standalone-only` holds the walk until the page runs as an installed app. Open the address in the browser, add it to the
  home screen, and open it from there: the walk then runs inside the installed app, which has storage of its own.

The walk covers: sign-up and a memo written online; the app installed and the reading copy written; a start with the network
cut, as the user, with the timeline; a memo written with no network, kept over a reload and created exactly once; the status reading "Offline" with its count, the
memo's mark and its words, and the confirmation once back online; a server
that gives no answer while the browser reports online; a memo with a file; a picture shown with no network; a new version that
waits for the reload to be accepted; the app coming back signed in, and installing itself again, after everything it stored is thrown away; and signing out leaving
nothing behind.
