# Offline

What lets the web app keep working when the memos server does not answer. The design, its decisions and the order it is built
in are in [`docs/design/offline-mode.md`](../../../../docs/design/offline-mode.md). This folder has no React in it; the hooks
that read it are `useReachability` and `useOutbox` in `web/src/hooks/`.

| File               | Holds                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `reachability.ts`  | Whether the server is answering, the fetch wrapper that reports it, and the `/healthz` probe               |
| `db.ts`            | The one IndexedDB database, and a helper that resolves only when a write is durable                        |
| `drafts.ts`        | Draft records, file bytes shared with the outbox and cleanup after the last reference is gone              |
| `ids.ts`           | Memo and attachment IDs made in the browser                                                                |
| `outbox.ts`        | Unsent memos and comments: the stored records, their files, and the in-memory view the interface reads     |
| `outbox-drain.ts`  | Sending the outbox, and what each reply from the server means for an item                                  |
| `pending-files.ts` | Local URLs for the files of an unsent memo, so its card can show them                                      |
| `limits.ts`        | The size checks a memo passes before it is queued                                                          |
| `reading-copy.ts`  | What the user last saw: the account and instance snapshots, the stored views, and the image cache's switch |
| `register-sw.ts`   | Registering the service worker, and whether a new version waits for a reload                               |

The service worker itself is `web/src/sw/sw.ts`, emitted as `/sw.js` by `web/vite/service-worker.mts`. It keeps the app's files
and the attachment images that were shown, and never an API response.

## Rules

- **Judge the connection by the server's replies.** Use `getReachability()` or `useReachability()`. `navigator.onLine` is only
  trusted when it says the device is offline.
- **No answer is not a refusal.** `isTransportFailure(error)` tells the two apart. Only a refusal may sign the user out, clear
  a token, or set an unsent memo aside. One exception: a memo whose failure stays unclear (a server error) after five tries is
  set aside too, with Retry offered, so it does not hold up the ones behind it. At startup a server error is not a refusal
  either: `AuthContext` keeps the session and the app tries again.
- **Drafts belong to an account and editor.** The editor restores a draft before accepting input. Local files keep a stable
  ID across reloads and the handoff to the outbox. Clear their bytes only after checking both stores in the same transaction.
  Turning off offline reading keeps drafts. Explicit sign-out discards them after confirmation.
- **The latest draft save wins across tabs.** Every save or discard claims its order when requested—including debounced
  saves and deletes—before any database connection or attachment read starts. An older save that finishes later leaves the
  newer draft, its files and its checkpoint untouched. Signing out invalidates the account's in-flight revisions.
- **A new memo is written to the outbox before any network call**, online or not, and removed only after the server confirms
  it. There is no separate offline path, so a save that fails while the browser reports online is covered by the same code.
- **A create carries an ID made here.** A committed create returns `AlreadyExists` on retry even if it bound the files
  or used the last quota slot. The drain fetches the memo and verifies ownership before accepting the result.
- **Only the answer to the current request settles it.** After a lost reply, `UpdateMemo` applies only outstanding local
  edits, including outgoing references and custom timestamps. A missing record can mean another tab confirmed it.
  Discarding a queued create can undo it on the server. Discarding a rejected change only removes the local record.
  Rate-limit deadlines apply across tabs.
- **A memo still in the outbox is never fetched.** Its name does not exist on the server yet. `findMemoRecord` and the detail
  query answer it from the outbox; a `NotFound` would strip it from every cached view.
- **Mutations use `networkMode: "always"`.** A write that cannot reach the server fails at once and the editor keeps the draft.
  Queries pause while the server is unreachable and refetch when it answers.

- **An unsent memo's files have their final names.** `getAttachmentUrl` and its siblings ask `pending-files.ts` first and
  show local bytes. The outbox stops handing those out before a sent memo is drawn; never revoke an object URL the moment a
  file has uploaded, because views memoize the URLs they built.

- **The reading copy follows the query cache.** `startViewStore` restores a view when its query is created and writes it when
  a fetch succeeds. `isStoredQuery` is the allowlist, and names each key it keeps: a new query key is left out until it is
  added. A confirmed deletion also removes the memo from stored details and collections. An administrator's views, invitations, notifications and settings stay out. A view with nothing stored shows
  `OfflineUnavailable`, not an error.
- **Nothing is decided about the user while startup is loading.** "No user yet" is not "signed out": the image cache, the
  snapshots and the views are created or cleared only once the identity is known.
- **Signing out, a refused session and the device switch clear the reading copy.** `clearReadingCopy` deletes the snapshots,
  views and images. The worker takes a shared Web Lock while opening the image cache. Clearing takes the same lock
  exclusively. The app shell and the outbox survive.
- **A new worker waits.** Accepting the reload sends `SKIP_WAITING`. Closing the last old tab also activates the update.
  Each install reuses unchanged hashed assets from older shells and fetches HTML and public files again.
  Previously used renderers and languages carry over while their hashes match. Other open tabs can reload when ready. Compatible reading copies survive app updates.

- **Say it from the user's side.** A memo is saved and synced, never "sent". Use the three phrases and nothing else: "Offline",
  "Saved on this device", "Couldn't sync". Read the state with `useSyncStatus` and mark a memo with `useShowsAsWaiting`, which
  keep a memo that is only passing through the outbox from flashing a mark. Red is for "couldn't sync" alone.

## Tests

Unit tests are `tests/reachability.test.ts`, `outbox.test.ts`, `outbox-drain.test.ts`, `reading-copy.test.ts`,
`memo-save-queue.test.ts`, `memo-record-pending.test.ts` `edit-draft.test.tsx` and `editor-draft-files.test.ts`, on `fake-indexeddb`. The browser suite in
`tests/offline/` runs the built app with its service worker against a server on an empty data directory: `pnpm test:offline`
from `web/` (after `pnpm exec playwright install chromium`, or with `PLAYWRIGHT_CHANNEL=chrome`).
Safari, iOS Safari and Firefox are checked with the scripted walk in `tests/offline/cross-browser/`; see its README.
