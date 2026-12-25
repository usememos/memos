# Offline Mode Design: Reading Copy and Capture Queue

Status: Proposed

Date: 2026-11-29

Related: [MemoEditor](../../web/src/components/MemoEditor/README.md),
[Markup: first release](drawing-annotation-and-recovery.md) for draft recovery,
[User Usage Limits](user-usage-limits.md) and [API Abuse Controls](api-abuse-controls.md) for the refusal contracts.

## Summary

The web app can be installed but needs the server for every screen. With no connection it cannot start, a failed startup check
looks like a sign-out, and a save that cannot reach the server can lose what was typed.

This design makes the web app usable without the server in two parts that share one foundation:

- **Reading copy.** A service worker keeps the app itself in the browser so it starts with no network. The app keeps the last
  version of each view the user opened, and the account it was opened with, in a browser database. Offline, the user sees what
  they saw last.
- **Capture queue.** A new memo or comment is written to a durable outbox in the browser before any network call, appears in the
  timeline at once, and is sent when the server answers. The outbox drains in the order things were written.

The server stays the only source of truth. There is no sync protocol, no schema change and no API change: the design uses the
client-supplied `memo_id` and `attachment_id` the API already accepts to make a retried create safe. Editing, deleting and
searching offline need a full local replica with server support. They are not part of this design; where offline mode is meant
to end, and the steps that lead there, are under [Target and next steps](#target-and-next-steps).

The choices that shaped this design are listed with their dates under [Decisions](#decisions).

## Goals

- The app starts with no connection, and the user stays signed in.
- Views opened before are readable offline, with the thumbnails and images that were shown.
- A new memo or comment, with its files, can be saved at any time. It is never lost to a network failure, a reload or a crash.
- Queued writes are sent in the order they were made, and a retry never creates a duplicate.
- A memo the server will never accept does not block the ones behind it, and the user can see why and fix or discard it.
- Local data is removed on sign-out and is never shown to another account in the same browser.
- An instance served over plain HTTP keeps working as it does today.
- No change to the database schema, the API, the MCP server or the memo archive format.

## Non-goals

- Editing, deleting, pinning or archiving existing memos offline, and reacting offline.
- Filtering or searching memos that were not loaded before.
- A local replica, a change feed, deletion records or conflict resolution. See [Target and next steps](#target-and-next-steps).
- CRDTs or live co-editing.
- Sending queued writes while the app is closed.
- Keeping audio, video or document originals for offline use.
- Encrypting the local copy. A key stored beside the data it protects adds little.
- Hosting under a sub-path. The frontend is origin-absolute today and stays so.

## Current state

Verified at `f37ab28b5`.

- **Installable, online-only.** `web/public/site.webmanifest` exists. There is no service worker, Cache Storage, IndexedDB or
  query persistence in `web/src`. `vite-plugin-pwa` was added and removed twice (`a1066322c`/`a2180f177` in 2022,
  `be2db3f17`/`aa136a277` in 2023) with no recorded reason.
- **Nothing is cacheable by default.** HTML is served `no-cache, no-store`, hashed files under `/assets/` are `immutable`, and
  other static files get `max-age=3600` (`server/frontend/frontend.go`). Every API response is `no-store` so that "a memo that
  later loses access cannot remain readable from a browser or intermediary response cache" (`server/api/api.go`). Attachment
  responses are `private, no-store` unless the memo is public (`server/fileserver/fileserver.go`).
- **API calls are binary POST.** Both Connect transports set `useBinaryFormat: true` (`web/src/connect.ts`). Cache Storage only
  stores GET responses, so a service worker cannot cache API traffic.
- **Startup depends on the network.** `AuthProvider.initialize` treats any error from `GetCurrentUser` as signed out and clears
  the access token (`web/src/contexts/AuthContext.tsx`). The instance profile and user settings are fetched into React state,
  outside the query cache.
- **Session.** The access token lasts 15 minutes and lives in `localStorage`; the refresh token lasts 30 days in the HttpOnly
  `memos_refresh` cookie and rotates on every refresh (`server/auth/token.go`).
- **Query cache.** One in-memory TanStack Query v5 cache with a 5-minute `gcTime`. Query keys embed the full list request, so the
  cache is a set of views. Cached values are protobuf-es messages holding `bigint` and `Timestamp` fields.
- **Creates wait for the server.** `useCreateMemo` is not optimistic and does not send `memo_id`
  (`web/src/hooks/useMemoQueries.ts`). Attached files upload at save time; an image inserted into the text uploads at once.
- **Drafts.** New memos and comments keep a text draft in `localStorage`. Edits of existing memos keep nothing, and file bytes
  are never kept (`web/src/components/MemoEditor/edit/EditSession.tsx`).
- **Retry-safe creates already exist on the server.** `CreateMemoRequest.memo_id` is optional and a duplicate returns
  `AlreadyExists` (`server/api/memo_create_helpers.go`). The upload spec accepts `attachment_id`. Within one upload session a
  repeated finish returns the attachment already stored; a new session under an ID that exists is not answered that cleanly
  (`server/api/attachment_upload.go`).
- **Uploads cannot resume across an outage.** Upload sessions are process-local with a 30-minute idle limit
  (`server/api/upload_session.go`).
- **Refusals are distinguishable.** A rate limit is `RESOURCE_EXHAUSTED` with `RetryInfo`; a usage limit is `RESOURCE_EXHAUSTED`
  without it (`server/api/ratelimit.go`).
- **Live updates.** `/api/sse` sends a contentless hint. The client already elects one leader tab with a Web Lock, shares events
  over a `BroadcastChannel`, backs off on reconnect and refreshes active queries after a gap
  (`web/src/hooks/useLiveMemoRefresh.ts`). The sidebar account row shows a dot on the avatar while the stream is down
  (`web/src/components/AppSidebar/SidebarAccount.tsx`).
- **Sign-out** clears the query cache and every `localStorage` key except four interface preferences
  (`web/src/components/UserMenu.tsx`).

## Research

A survey on 2026-11-29 covered shipped products, sync engines, CRDT libraries and browser limits. The findings that shape this
design:

- Products with a central server converge on a snapshot, a pull by cursor, and a durable outbox of writes that each carry an ID
  ([Todoist Sync API](https://developer.todoist.com/sync/v9),
  [Trilium sync](https://docs.triliumnotes.org/developer-guide/concepts/sync)). This design takes the outbox and leaves the rest.
- Sync engines that read from an existing database need Postgres change capture and a second service, and none reads from
  SQLite ([Zero](https://zero.rocicorp.dev/docs/self-host), [Electric](https://electric.ax/docs/sync/guides/deployment),
  [PowerSync](https://docs.powersync.com/installation/database-setup.md)). A single binary on three databases cannot host one.
- The data loss reported by comparable apps comes from treating a failed request as something other than "the server is
  unreachable": a queue that engages only when the browser reports offline, or text dropped during a dead connection
  ([Blinko #1280](https://github.com/blinkospace/blinko/issues/1280),
  [Outline #13726](https://github.com/outline/outline/issues/13726)).
- Service workers register only on HTTPS or localhost
  ([MDN](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts)). Safari deletes a site's script-written
  storage after seven days of browser use without a visit, and background sync exists only in Chromium browsers
  ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)).
  `navigator.onLine` is unreliable: a device with no route to the server still reports online
  ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/onLine)).
- Whole-cache persistence in TanStack Query re-serializes the cache on every change and blocks the main thread at scale; the
  maintainers point to per-query persistence instead ([TanStack/query #9775](https://github.com/TanStack/query/issues/9775)).

Demand: [#2690](https://github.com/usememos/memos/issues/2690) asks for memos saved locally and sent in order, and
[#6231](https://github.com/usememos/memos/issues/6231) says read-only access to content already shown would be enough.

## Proposed design

### Parts

| Part | Lives in | Holds | Needs a secure context |
| --- | --- | --- | --- |
| App shell | Service worker and Cache Storage | The files that start the app | Yes |
| Reading copy | IndexedDB and Cache Storage | The account, its settings, views opened before, images shown | Yes, to be useful |
| Editor drafts | IndexedDB | Unfinished memos, comments and edits, including local files | No |
| Outbox | IndexedDB | Unsent memos and comments with their file bytes | No |
| Reachability | Memory | Whether the server is answering | No |

On an origin that is not a secure context there is no service worker, so the app cannot start offline and the reading copy is not
kept. The outbox still works there: a save that fails is kept, survives a reload, and is sent once the server answers.

### Reachability

One store holds whether the server is answering, with two values: `online` and `unreachable`.

- `navigator.onLine === false` means `unreachable`. `true` means nothing.
- A request that fails at the transport level (no response, connection reset, timeout) moves the state to `unreachable`. Any
  response from the server, including a refusal, moves it to `online`.
- A gateway's answer in place of the server's counts as no answer: a 502 or a 504, and a 503 that is not a JSON error with a
  `code`. The server's own `Unavailable`, which it sends when an AI provider is down, is an answer.
- While `unreachable`, the app probes `GET /healthz`. It probes when the app starts, when the tab becomes visible, when the
  browser reports a network change, when the live stream reconnects, and on a timer that backs off from 2 seconds to 60 seconds
  with jitter.

The store drives three things: TanStack Query's `onlineManager`, so queries pause while unreachable and refetch on return; the
outbox drain; and the status shown in the sidebar.

### Startup and session

After every successful startup the app saves a snapshot of the current user, the user settings and the instance profile.

Startup then distinguishes two failures that are the same today:

- **The server refuses the session** (`Unauthenticated`). The app clears the access token and the reading copy and shows sign-in,
  as it does now.
- **The server does not answer.** If a snapshot exists, the app starts as that user in the `unreachable` state and keeps the
  token. If none exists, it shows a "can't reach your server" screen with a retry, not the sign-in page.

A device offline for more than 30 days has lost its refresh token. On return the server refuses the session and the user signs
in again. The outbox is kept across that sign-in and resumes for the same user. The reading copy is not shown once its last
successful refresh is older than 30 days, which bounds how long data from a session that may have been revoked stays readable.

### App shell

A service worker at `/sw.js` with scope `/`. The worker is hand-written and lives in the repository. A short build step writes
the list of built files and their hashes into it. No service worker library is added: the files are content-hashed, which is the
simple case, and owning the update flow matters more here than the cases a library covers.

- **Precache.** `index.html` and the build's files under `/assets/`. The build is about 290 files and 12 MB, so the precache
  holds what the main routes need. Non-English translations, map assets, math rendering and code highlighting load on demand.
  The browser suite checks the uncompressed installation against a 4.25 MiB budget.
- **Navigation.** An SPA navigation is answered with the cached `index.html`. Static files keep their own responses. Requests under `/api`, `/memos.api.`, `/file`,
  `/mcp`, `/healthz` and `/.well-known`, and `/robots.txt` and `/sitemap.xml`, are never answered by the fallback.
- **Assets.** Cache first. File names carry a content hash, so a cached file is never stale.
- **API calls.** Passed through untouched. The worker never stores an API response.
- **Updates.** A new worker installs into a new cache. It activates when the user accepts the reload or the last old tab closes.
  Installation copies unchanged hashed assets from earlier shells and fetches HTML and fixed-name public files again.
  Other open tabs can still load their hashed assets. On activation the worker deletes retired shells whose clients have left.
- **Old client, new server.** A cached app can be older than the server after an upgrade. The API compatibility rule already
  requires additive changes, so an older client keeps working until the user accepts the update.

The worker is not registered by the Vite dev server.

Server change: `/sw.js` gets its own `no-cache` rule in `server/frontend/frontend.go`. Without it the script falls under the
one-hour policy for static files.

### Reading copy

The reading copy has three kinds of content.

**Account snapshot.** The current user, user settings and instance profile, described above.

**Views.** The data of queries on an allowlist: memo lists, memo details, comment lists, memo lookups, user profiles and stats,
and Space lists, details and members. The list names each query key that is kept; a key nobody has decided about is left out.
Admin data, the instance's member list, user settings, Space invitations, access tokens, webhooks and identity provider
settings are never written.

- Each query is stored as its own record, keyed by its query hash, and restored when a view mounts with no data in memory. This
  is per-query persistence; the whole cache is never serialized in one piece.
- Optimistic and event-driven cache writes are persisted explicitly, because a per-query persister does not see `setQueryData`.
- Values are stored by structured clone, which keeps `bigint` and byte arrays. Records carry a schema version. Compatible snapshots and views
  survive an app update so the first start after an update can still be offline.
- A record is dropped when it is older than 30 days, and the oldest are dropped beyond a fixed count.
- When a refetch finds a memo gone or no longer readable, the existing code strips it from every cached view. The same strip
  applies to the stored records.

A view that was never opened has no record. Offline it shows an empty state that says so.

**Images.** The service worker keeps thumbnails and images the app displayed, in a Cache Storage cache that is deleted with the
reading copy.

- Stale-while-revalidate, because an attachment URL is not content-addressed: an edited drawing keeps its URL. Before replacing a drawing, the editor fetches its current scene directly from the server.
- Only successful same-origin `image/*` responses of at most 5 MB: thumbnails, and full images the user opened. Range requests,
  audio, video, documents and responses redirected to external storage are not stored. An ineligible replacement or an HTTP
  401, 403, 404 or 410 removes the old entry.

**Access that was removed.** A memo that stops being visible to the user remains in the reading copy until the next successful
refresh of a view that contained it, and at most 30 days. This reverses the `no-store` property for the signed-in browser and is
the cost of keeping a copy at all.

**The switch.** `Keep memos on this device`, on by default, kept with the other per-browser choices in
`memos-device-preferences`. Turning it off deletes the reading copy and stops writing it. It does not affect the app shell,
which holds no user data, or the outbox, which holds only the user's own unsent writes. Personal settings → Offline holds
the switch and, while it is on, what is kept on the device: counts of distinct memos and comments, the number of cached
images with their size, and the estimated size of the whole copy. The figures follow the copy as it is written and cleared.
Unsent writes and their attachments are reported separately, and only the kinds that are waiting are listed.

On an origin that is not a secure context the switch is shown disabled, with the reason that it needs HTTPS. Nothing else in the
app mentions it.

### Outbox

**One path for every create.** A new memo or comment always goes through the outbox, online or not:

1. The app generates the memo's ID, and an ID for each file.
2. It writes the request and the file bytes to IndexedDB and waits for the transaction to complete.
3. It shows the memo in the timeline as pending.
4. It tries to send.

Online, the user sees the memo appear at once and the pending mark clear a moment later. Because there is no separate offline
path, a save that fails while the browser believes it is online is handled the same way as one made offline.

**Record.**

| Field | Content |
| --- | --- |
| `id` | The memo ID, generated with `crypto.getRandomValues` in the format `memo_id` accepts |
| `user` | The resource name of the user who wrote it |
| `order` | An increasing number that fixes send order |
| `request` | The `CreateMemoRequest`, including `parent` for a comment and the client-set `create_time` |
| `files` | For each file: its `attachment_id`, name, type, size, a reference to the stored bytes, and whether it has uploaded |
| `state` | `queued`, `sending` or `rejected` |
| `attempts`, `lastError` | For back-off and for showing why an item was rejected |

`create_time` is set when the memo is written, so a memo keeps the time it was captured, not the time it was sent.

**Files.** A file's ID is known before it uploads, so content can reference a managed attachment by its final URL from the
start. Until the upload finishes, the editor and the pending card show the file from its local bytes. Each file uploads from the
first byte with its `attachment_id`. Before repeating an upload whose earlier attempt may have finished, the app asks for
`attachments/<id>`: if it exists, belongs to this user and has the same size, the file counts as uploaded.

**Draining.** One tab drains at a time, holding a Web Lock. Where Web Locks are unavailable every tab may drain; client-made IDs
make a double send harmless. Items are sent in `order`. For each item the app refreshes the access token if needed, uploads the
files that have not uploaded, then calls `CreateMemo` with `memo_id`. A comment whose parent is still in the outbox waits for
it.

**Outcomes.**

| Server reply | Meaning | Action |
| --- | --- | --- |
| OK | Created | Delete the record and its bytes; replace the pending card with the server's memo |
| `AlreadyExists` | An earlier attempt succeeded and its reply was lost | Fetch the memo. If the creator is this user, treat as created, and send what the user changed since as an update. If not, the ID collided: generate a new one and retry |
| No response, `Unavailable`, `DeadlineExceeded` | The server is not answering | Keep queued; mark unreachable; retry with back-off |
| `ResourceExhausted` with `RetryInfo` | Rate limited | Keep queued; wait the stated delay |
| `Unauthenticated` | The session ended | Pause the queue and ask the user to sign in; keep everything |
| `ResourceExhausted` without `RetryInfo`, `InvalidArgument`, `PermissionDenied`, `FailedPrecondition`, `NotFound` | The server will not accept this | Mark `rejected` with the reason and move to the next item |
| `Internal`, `Unknown` | Unclear | Retry with back-off up to five times, then mark `rejected` |

A rejected item stays in the outbox until the user edits it, retries it or discards it. Editing reopens the composer with its
content and files and replaces the record. A comment whose queued parent was rejected is held with it.

**Refusing early.** The composer does not check size limits today; the server refuses and the draft is kept. With a queue, a
refusal arrives later and is harder to act on, so the composer checks a memo's content size and each file's size against the
user's limits at save time when it knows them. Count and storage limits can only be judged by the server.

**Protecting unsent items.** The outbox is the only place that holds something the server does not have.

- The app asks for persistent storage with `navigator.storage.persist()` when the first item is queued. Browsers may decline.
- An item unsent for more than three days is called out in the pending list.
- Signing out with unsent items asks for confirmation and names the count. Confirming discards them.
- If the session ends without a sign-out, the outbox is kept for that user and resumes when they sign in again. Another user
  signing in on the same browser does not see it. Items that have waited 30 days for their user are deleted.

### Draft recovery

A draft belongs to the account and the editor it was started in. New memos use the composer scope and optional Space,
comments use the parent memo, and edits use the saved memo's name. Opening the same editor restores the Markdown,
destination, audience, location, references, custom times, uploaded attachments and local files in their original order.
A draft with only a file is recoverable. Restoring a draft never queues it.

The editor saves to IndexedDB after a short pause in typing and immediately when the file list changes. It flushes pending
changes when hidden or closed. A synchronous checkpoint in `localStorage` covers the last changes until the database commits.
Old text drafts still open. If storage fails, the editor warns that recovery may be incomplete. A file is recoverable only
after the browser has stored its bytes.

Local files use stable IDs. Preview URLs are rebuilt on each load. An inline image keeps the ID in its Markdown. If placement
was interrupted before the editor inserted the Markdown, the file is restored as an attachment. Drafts and queued items share
the file store. Saving hands the same bytes to the outbox. Removing a file, discarding a draft or syncing a memo only frees
bytes that no draft or queued item still needs.

An edit carries the memo's `update_time` at the start of editing. If it has changed, the user chooses between the draft and
the current memo. Saving an edit of a server memo still requires the server. Saving, cancelling an edit or choosing the current
memo clears its draft. Closing a new memo or comment keeps it.

Completed voice recordings and drawings added to the editor are files. Recovery of a recording still in progress or an open
[markup canvas](drawing-annotation-and-recovery.md) remains outside this design.

### Interface

The interface speaks from the user's side. A memo is saved and synced, never "sent"; three phrases carry every state.

| Phrase | Means | Tone |
| --- | --- | --- |
| Offline | The app gets no answer from the server | Neutral. Offline is normal |
| Saved on this device | A memo that is safe here and will sync by itself | Neutral |
| Couldn't sync | A memo the server did not accept, which needs the user | Danger. The only state in red |

- **Status.** One row above the sidebar's account row, in words: "Offline", with "N waiting to sync" beside it, or "N couldn't
  sync". On a phone, where the sidebar is a closed drawer, the same status is in the header. Nothing is shown when the server
  answers and nothing is waiting. The avatar's dot keeps its older meaning, the live-update stream, and is not used for offline.
- **Waiting list.** Opened from the status: which memos are saved only on this device, each linking to its own page. Offline it
  has no button, because nothing needs pressing; back online with memos still waiting it offers "Sync now".
- **A waiting memo.** Shown in the timeline where it will live, marked by a small icon after its time. The words are on hover,
  focus or tap, as for the audience icon. It offers Edit and Discard. A memo saved while the server answers passes through the
  outbox in a moment and is not marked: the mark and the status only appear once a memo has waited 1.5 seconds, or at once
  while offline.
- **A memo that couldn't sync.** Says so in words in its header, with the reason and what to do on the card itself, since a
  tooltip cannot be opened by touch. It offers Edit and Discard. Retry is offered only when the failure was never understood;
  after a refusal, sending the same content again is refused again.
- **Filtered views.** Waiting memos lead the plain timeline only. Whether one belongs under a tag or a search is the server's
  call, so a filtered view shows what the device kept for it, or "Not available offline".
- **Freshness.** Offline, a list says when it was last refreshed: "Showing memos as of 2:14 PM."
- **Things that need the server.** Editing, pinning, archiving and deleting a saved memo stay in its menu, disabled, with one
  note at the foot of the menu. Reacting is left out while offline.
- **Back online.** One confirmation, "Back online. N synced.", and only when something was waiting.
- **Start with nothing kept.** "Can't reach Memos" names both causes, a device that is offline and a server that is down, and
  says it is already trying again.
- **Update.** When a new version of the app waits, a row above the account row says "Memos was updated" and reloads when
  pressed; the phone header says "Reload to update" in the status slot, which a sync status takes first. It is a row, not a
  toast: a toast that stays covered the phone header and the composer's Save button.

Every new string is translated into all locales.

### Clearing local data

| Event | App shell | Reading copy | Outbox | Drafts |
| --- | --- | --- | --- | --- |
| Sign-out | Kept | Deleted | Deleted after confirmation | Deleted after confirmation |
| The server refuses the session | Kept | Deleted | Kept for that user | Kept for that user |
| A different user signs in | Kept | Deleted | The previous user's items stay hidden, and are deleted after 30 days | Hidden from the new user |
| The device switch is turned off | Kept | Deleted | Kept | Kept |
| A new app version takes over | Replaced | Records with a compatible schema are kept | Kept | Kept |

### Server changes

The server serves `/sw.js` with `no-cache`. When a create with a client-supplied ID fails, the server checks whether
the caller already owns a memo under that ID. If so, it returns `AlreadyExists` even when the first attempt bound the
attachments or used the last quota slot. Successful creates need no extra lookup. The retry never updates the memo.
The client fetches it and applies any outstanding edits separately. No migration, proto change or new endpoint is required.

## Verification

- Unit tests for the outbox: ordering, the outcome table, the `AlreadyExists` ownership check, a comment waiting on its parent,
  and a rejected item not blocking the queue.
- Unit tests that a memo list survives a write to IndexedDB and a read back with its `bigint` and `Timestamp` fields intact.
  `fake-indexeddb` covers most of this; it does not pass the full IndexedDB test suite, so the browser suite repeats the check.
- Browser tests against a built instance (see [Needs a go-ahead](#needs-a-go-ahead)): start with the network off; write a memo offline and see exactly one memo
  after reconnecting; drop the reply to a successful create and see no duplicate on retry; a refused memo with a later one that
  still sends; the update prompt.
- Server tests for the `/sw.js` cache header and retries after binding an attachment or filling the memo quota.
- Manual checks in Safari, iOS Safari and Firefox. Playwright supports service workers only in Chromium, so these run as the
  scripted walk in `web/tests/offline/cross-browser/`.

Commands: `cd web && pnpm lint && pnpm test && pnpm build`, the browser suite, and `go test -v -race ./server/...`.

## Implementation files

The browser logic lives in `web/src/lib/offline/`, with React hooks in `web/src/hooks/`. The server handles the
worker's cache header and duplicate create requests.

| Files | Change |
| --- | --- |
| `web/src/lib/offline/reachability.ts` (new) | The `online`/`unreachable` store, the transport-failure test, the `/healthz` probe and its triggers |
| `web/src/connect.ts` | Report each request's outcome to reachability. A token refresh that fails for a transport reason no longer calls `redirectOnAuthFailure` |
| `web/src/lib/query-client.ts` | Drive `onlineManager` from reachability. Attach the stored-view persister |
| `web/src/contexts/AuthContext.tsx`, `web/src/contexts/InstanceContext.tsx` | Tell a refusal from no answer. Save the account snapshot, and start from it when the server does not answer |
| `web/src/main.tsx`, `web/src/components/ServerUnreachable.tsx` (new) | The retry screen. Register the service worker |
| `web/src/hooks/useLiveMemoRefresh.ts` | Tell reachability when the stream reconnects |
| `web/src/lib/offline/db.ts` (new) | Open and upgrade the IndexedDB database; a small promise wrapper. No library |
| `web/src/lib/offline/ids.ts` (new) | Memo and attachment IDs from `crypto.getRandomValues` |
| `web/src/lib/offline/outbox.ts`, `outbox-drain.ts` (new) | The record store, and the drain loop with the outcome table, the ownership check and back-off |
| `web/src/lib/offline/pending-memo.ts`, `pending-files.ts` (new) | Build a `Memo` from an outbox record; resolve a pending attachment URL to its local bytes |
| `web/src/hooks/useOutbox.ts` (new) | Outbox items, the pending state of one memo, and the retry, edit and discard actions |
| `web/src/components/MemoEditor/edit/services/memoService.ts`, `uploadService.ts`, `validationService.ts` | Creates enqueue; uploads send `attachment_id` and check for an earlier finished upload; size checks at save time |
| `web/src/components/MemoEditor/edit/hooks/useMemoSave.ts`, `useInlineImageUpload.ts` | A create completes once it is queued. An inline image gets its ID first and defers its upload when the server is unreachable |
| `web/src/hooks/useMemoQueries.ts` | `CreateMemo` sends `memo_id`. A pending memo's name is answered from the outbox and never fetched. Removing a memo from the cache also removes it from the stored views |
| `web/src/components/PagedMemoList/PagedMemoList.tsx`, `web/src/components/MemoView/components/MemoCommentListView.tsx` | Show pending items |
| `web/src/components/MemoView/components/MemoHeader.tsx` and the memo action menu | The not-sent mark and the rejected reason; Retry, Edit and Discard; other actions off for a pending memo |
| `web/src/components/AppSidebar/SidebarAccount.tsx`, `web/src/components/OutboxPanel/` (new) | Status and count on the account row; the pending list |
| `web/src/components/UserMenu.tsx`, `web/src/utils/auth-redirect.ts`, `web/src/lib/offline/clear.ts` (new) | The clearing rules, and the sign-out confirmation when items are unsent |
| `web/src/components/MemoEditor/edit/services/cacheService.ts`, `initialState.ts`, `EditSession.tsx`, `hooks/useAutoSave.ts` | Drafts of edits with the memo's `update_time`, and the changed-memo choice |
| `web/src/sw/sw.ts` (new), `web/vite/precache-manifest.ts` (new), `web/vite.config.mts` | The worker, the build step that writes the file list into it, and a stable `/sw.js` output |
| `web/src/lib/offline/register-sw.ts` (new) | Register in production builds on secure contexts; raise the update prompt |
| `web/src/lib/offline/snapshot.ts`, `view-store.ts` (new) | The account snapshot; the stored views with their allowlist, age limit and count cap |
| `web/src/hooks/useDevicePreferences.ts`, `web/src/components/Settings/OfflineSection.tsx` | The `Keep memos on this device` switch |
| `web/src/locales/*.json` | Every new string, in all locales |
| `server/frontend/frontend.go`, `server/frontend/frontend_test.go` | The `no-cache` rule for `/sw.js` |
| `server/api/memo_service.go`, `server/api/test/memo_service_test.go` | Recognize a committed create when a retry fails validation |
| `web/tests/*.test.ts(x)`, `web/tests/offline/` (new) | Unit tests, and a browser suite that runs against a built instance |
| `AGENTS.md`, `web/src/components/MemoEditor/README.md`, `web/src/lib/offline/README.md` (new), `drawing-annotation-and-recovery.md` | Contributor guidance; an amendment to the markup design for text drafts of edits |

`web/src/hooks/useMemoQueries.ts` keeps its per-memo update queue untouched. Edits stay online-only and do not pass through the
outbox.

Two rules the files above must hold to:

- **A pending memo is never fetched.** Its name does not exist on the server yet, and a `NotFound` would make the existing code
  strip it from every cached view. Detail and lookup queries answer pending names from the outbox.
- **A pending memo is shown where it was written.** It sits at the top of the list its composer belongs to and of the unfiltered
  timeline of the same scope; a pending comment sits in its parent's comment list. The browser cannot evaluate a filter, so a
  pending memo does not appear in other filtered views until it is sent.

## Implementation order and acceptance

Each step can ship alone. Later steps build on earlier ones, never the reverse.

### 0. Settle three unknowns first

Short trials, thrown away afterwards. Each has a fallback, so none blocks the design.

| Unknown | Trial | Fallback |
| --- | --- | --- |
| Whether a view restores while offline | On the pinned TanStack Query version, a custom `persister` with `networkMode: "offlineFirst"` restores a record while `onlineManager` reports offline, and the restored data refetches once online | Load the stored views into the cache at startup, with a longer `gcTime` for allowlisted queries |
| Whether Vite 8 can emit the worker | A second entry builds to `/sw.js` at the output root with no hash, and a `generateBundle` hook sees the final file list including CSS and fonts | A script that runs after the build, reads the output directory and writes the list into the worker |
| Whether messages survive the database | A `ListMemos` response written to IndexedDB and read back keeps its `bigint` and `Timestamp` fields in Chromium, Safari and Firefox | Store each message with `toBinary` and its schema name |

### 1. Reachability and startup

No storage is added. This step alone fixes the sign-out on a dead connection.

- Add the reachability store and wire it to the Connect interceptor, `onlineManager` and the live stream.
- `AuthProvider.initialize` clears the token only on a refusal. With no answer and a token present, it shows the retry screen
  and recovers without a reload when the server returns.
- The account row's status reads from reachability as well as from the live stream.

Acceptance:

- With the server stopped, reloading the app shows the retry screen, the access token is still in `localStorage`, and starting
  the server brings the app back without a reload.
- A revoked session still lands on sign-in.
- A browser that reports online with the server stopped is treated as unreachable within one failed request.
- `tests/auth-context-initialization.test.tsx` and `tests/auth-redirect.test.ts` cover both failures; `tests/reachability.test.ts`
  covers the state changes and the probe back-off.

### 2. The outbox

The largest step, in four parts that each leave the app working.

**2a. Text memos.** The database, IDs, the record store, the drain loop and the outcome table. `memoService.save` enqueues on its
create branch. The timeline shows the pending card with its mark, and the account row shows the count and opens the pending
list.

**2b. Files.** Attached files are stored with the record and upload during the drain with their `attachment_id`. Inline images
get their ID at insertion, keep uploading at once when the server answers, and fall back to the drain when it does not. Pending
attachment URLs resolve to local bytes.

**2c. Comments, rejection and editing.** A comment waits for a queued parent. A rejected item shows its reason with Retry, Edit
and Discard, and Edit replaces the record.

**2d. Guards.** The sign-out confirmation, the size checks at save time, the request for persistent storage, the three-day
callout, and deletion of another user's items after 30 days.

Acceptance:

- With the server stopped, saving a memo with a file shows it at once as not sent; it survives a reload; starting the server
  sends it, and exactly one memo with one attachment exists on the server.
- With the reply to a successful `CreateMemo` dropped, the retry ends with one memo, not two.
- A memo over the content limit is marked rejected with the reason, and a memo queued after it still sends.
- A rate-limited create waits the stated delay and then sends.
- Two tabs open while the outbox drains send each item once.
- Online, creating a memo behaves as before apart from appearing sooner. The edit path is unchanged.
- This works on a plain-HTTP origin.
- `tests/outbox.test.ts` and `tests/outbox-drain.test.ts` cover ordering and every row of the outcome table with mocked clients
  and `fake-indexeddb`.

### 3. Drafts of edits

- `cacheService` stores a draft under the `edit:` key with the memo's `update_time`; `initialState` restores it instead of
  clearing it.
- The editor shows the changed-memo choice when the stored `update_time` differs from the memo's.
- Append an amendment to the markup design saying text drafts of edits are kept and markup recovery stays deferred.

Acceptance: an edit in progress survives a reload; saving or discarding clears the draft; a memo changed on another device
offers the choice and never overwrites silently.

### 4. App shell, account snapshot and stored views

**4a. Service worker.** The worker, the build step, registration and the update prompt, with the `/sw.js` cache rule on the
server.

**4b. Account snapshot.** Saved after each successful startup. With no answer from the server, the app starts from it as that
user. The retry screen from step 1 remains for a browser with no snapshot.

**4c. Stored views.** The view store writes allowlisted queries as the query cache changes and restores them when a view mounts.
A view with no record shows the not-available empty state. Controls that need the server are disabled with a reason.

**4d. The switch and clearing.** The device preference, its disabled state on a non-secure origin, and every row of the clearing
table.

Acceptance:

- With the network off, a production build starts, shows the signed-in user, and renders the timeline and a memo opened earlier,
  with their thumbnails once step 5 lands.
- A view never opened shows the empty state, not an error.
- After a new build is deployed, the running app offers the reload and switches only when it is accepted; an open editor is not
  interrupted.
- Signing out leaves no reading-copy database and no image cache. Turning the switch off does the same and keeps the outbox.
- A memo that became unreadable disappears from the stored views after the next successful refresh.
- Neither the snapshot nor the stored views contain admin settings, access tokens or webhook data.
- `go test -v -race ./server/...` passes with the new cache-header case.

### 5. Image cache

The worker stores displayed thumbnails and opened images under the rules in Reading copy, only while the switch is on, and the
clearing code deletes the cache.

Acceptance: offline, images shown before still render; an edited drawing shows its new content after one online view; a 6 MB
image, an audio file and a file redirected to external storage are not stored.

### Needs a go-ahead

Both were approved on 2026-11-29 and are in: the dependency, and the `Offline` job in
`.github/workflows/frontend-tests.yml`.

- **A development dependency:** `fake-indexeddb`, for unit tests.
- **A new browser suite and CI job.** The existing Playwright suite runs test pages on a Vite server with no backend. Offline
  behaviour needs the built app served by the Go binary, so `web/tests/offline/` starts one on a scratch data directory, under a
  new `pnpm test:offline` script. Running it in CI adds a job that needs both toolchains.

Commands, from the repository root:

```bash
(cd web && pnpm lint)
(cd web && pnpm test)
(cd web && pnpm build)
(cd web && pnpm test:offline)
go test -v -race ./server/...
git diff --check
```

## Implementation progress

Unreleased. Every step is built, and every acceptance criterion above has a test that passes. Verified on 2026-11-29 with
`pnpm lint`, `pnpm test` (2,085 tests), `pnpm test:offline` (23 tests in Chrome against the built app and a real server) and
`go test -race ./server/...`.

### Step 0: the three trials

| Trial | Result | Consequence |
| --- | --- | --- |
| A view restores while offline (`experimental_createQueryPersister`, `networkMode: "offlineFirst"`, TanStack Query 5.108.4) | Half. The stored data is restored with the network off. The restored query then runs its own fetch at once, which fails: the query ends in `error` with an unhandled rejection, and it did not fetch again when `onlineManager` went back online | The fallback is built: the app keeps its own view store (`reading-copy.ts`). Queries pause while the server is unreachable and refetch when it answers, which the browser suite checks |
| Vite 8 emits the worker | Yes. A plugin emits one chunk named `sw.js` at the output root with no hash, and `generateBundle` sees the final list, styles and fonts included. The suite checks that every listed file is in the worker's cache | No script after the build |
| Messages survive the database | Yes. `bigint`, `Timestamp`, a value beyond 2^53 and bytes come back intact from IndexedDB in Chrome (a real `ListMemos` view, in the suite), Safari 26.6 and Firefox 152 (a throwaway page with a message-shaped object) | Views are stored as they are, with no `toBinary` |

### Acceptance criteria and the test that holds each

"Suite" is `web/tests/offline/offline.spec.ts`. Where the server's answer is hard to produce on demand, the suite supplies it
at the network edge and says so here; the app and its service worker are the real ones.

| Step | Criterion | Held by |
| --- | --- | --- |
| 1 | No server at startup: retry screen, token kept, back without a reload | Suite: "turning the device switch off…" (the retry screen shows only when nothing is kept to start from) |
| 1 | A revoked session lands on sign-in | Suite: "lands on sign-in when the session was revoked…", with the session really gone on the server. `tests/auth-context-initialization.test.tsx` |
| 1 | Online browser, stopped server: unreachable within one request | Suite: "treats a server that does not answer as unreachable…" |
| 2 | A memo with a file, saved with no server, survives a reload and is created once with one attachment | Suite: "keeps an offline inline image through reload and a lost create reply" |
| 2 | A lost reply to `CreateMemo` ends with one memo | Suite: "does not duplicate a memo…" |
| 2 | A refused memo is set aside with its reason, and the next one sends | Suite: "sets a refused memo aside…" (the refusal is supplied) |
| 2 | A rate-limited create waits the stated delay | Suite: "waits out a rate limit…" (the refusal is supplied, in the form `server/api/ratelimit.go` sends it) |
| 2 | Two tabs send each item once | Suite: "sends each memo once when two tabs are open…", counting the creations the server answered |
| 2 | Online, a new memo behaves as before | Suite: "signs up…" |
| 2 | Works on a plain-HTTP origin | Suite: "queues and sends on a plain-HTTP origin…", on a host name the browser does not treat as secure |
| 3 | An edit survives a reload; saving or discarding clears it; a memo changed elsewhere offers the choice | Suite: "keeps an unfinished edit through a reload…" and "keeps an offline inline image…". `tests/edit-draft.test.tsx`, `tests/editor-draft-files.test.ts` |
| 4 | With no network the built app starts as the user, with the timeline and a memo opened earlier | Suite: "starts with no network…" |
| 4 | A view never opened shows the empty state | Suite: "says so when a view was never opened…" |
| 4 | A new build is offered, applied only when accepted, and an open editor is left alone | Suite: "offers a reload when a new version is deployed…" |
| 4 | Signing out leaves no reading copy and no image cache; so does the switch, which keeps the outbox | Suite: "leaves nothing of the account behind…"; "turning the device switch off…" |
| 4 | A memo that became unreadable leaves the stored views after the next refresh | Suite: "drops a memo from the kept views…" |
| 4 | No admin settings, access tokens or webhook data are stored | Suite: "starts with no network…", as the instance's administrator |
| 4 | A restored view refetches when the server answers | Suite: "refreshes a view shown from the kept copy…" |
| 5 | Images shown before render with no network | Suite: "shows a picture that was seen before…" |
| 5 | A 6 MB image, audio and a redirect to external storage are not stored; an edited drawing shows after one online view | Suite: "keeps only complete, modest, same-origin images…" (the server's answers are supplied) |

### Safari, iOS Safari and Firefox

The plan's "Manual checks in Safari, iOS Safari and Firefox" were run as a scripted walk in each real browser on 2026-11-29,
with `web/tests/offline/cross-browser/` (its README says how). The walk was run again in all four after the status redesign
described under Interface, with steps added for it and for what a phone does to a web app; the table is the latest run. The built app is served through a small proxy that can cut the
network, and a script in the page walks the flows and reports each step.

| Step of the walk | Safari 26.6 (macOS) | iOS Safari 18.2 (iPhone 16 Pro simulator, 402 px) | Firefox 161 | Chrome 158 (control) |
| --- | --- | --- | --- | --- |
| Secure context, service worker and Web Locks available | Pass | Pass | Pass | Pass |
| Sign up and write a memo online | Pass | Pass | Pass | Pass |
| App installed; reading copy written (8 views, 2 snapshots) | Pass | Pass | Pass | Pass |
| Start with the network cut: the user and the timeline | Pass | Pass | Pass | Pass |
| A memo written with no network is kept | Pass | Pass | Pass | Pass |
| The status reads "Offline" with the count; the memo's mark opens its words on a tap | Pass | Pass | Pass | Pass |
| Back online is confirmed once, and the status clears | Pass | Pass | Pass | Pass |
| It survives a reload and is created exactly once | Pass | Pass | Pass | Pass |
| A server that gives no answer while the browser reports online | Pass | Pass | Pass | Pass |
| A memo with a file is sent with its attachment | Pass | Pass | Pass | Pass |
| A picture seen before shows with no network | Pass | Pass | Pass | Pass |
| A new version waits and is offered | Pass | Pass | Pass | Pass |
| It takes over when the reload is accepted | Pass | Pass | Pass | Pass |
| After everything it stored is thrown away, the app starts signed in and installs itself again | Pass | Pass | Pass | Pass |
| A memo interrupted mid-sync by a suspended page is created exactly once | Not run | Pass | Not run | Not run |
| Signing out leaves no reading copy and no image cache | Pass | Pass | Pass | Pass |

On the phone layout the status is in the header ("Offline · 1 waiting"), since the sidebar is a closed drawer there.

What a phone does to a web app was reproduced where it could be, since no physical phone was available to this work
(`xcrun devicectl list devices` reports none connected, and a phone on the local network gets no service worker from a
plain-HTTP address):

- **Storage eviction.** A browser's policy cannot be waited for, so its effect was produced directly: the worker, its caches,
  the database and local storage deleted, with only the session cookie left. In all four browsers the next visit starts signed
  in, installs the app again and writes a new reading copy. The Chrome suite also deletes the database under an open page
  ("recovers when the browser throws the site's storage away") and checks that the next memo is queued in a new one.
  Memos that were waiting when storage is evicted are lost; that risk is what the request for persistent storage and the
  three-day callout in the waiting list are for.
- **Suspension.** In iOS Safari the walk was run with `--suspend`: a memo's request reached the server, its answer was
  withheld, Safari was sent to the background for 48 seconds, and the connection was cut before it came back. The page's
  timers stopped for up to 11 seconds at a stretch, and the memo existed exactly once afterwards.
- **Installed app.** The walk has a `--standalone-only` mode that runs only inside an installed app. It passes in a Chrome app
  window (`--app=`, standalone display mode) on the desktop, every step. The iOS home screen was skipped by the maintainer's
  decision on 2026-11-29: adding the page there takes taps on the device, which could not be scripted on this machine. It is
  not an acceptance criterion. To run it later: start the harness with `--standalone-only`, open the address in Safari, add it
  to the home screen and open it from there.

### Differences from the plan above

- The outbox stores the create request with `toBinary`, so the structured-clone trial is not needed for it.
- `useCreateMemo` enqueues, and `memoService.save` hands it the files. The save flow already ended in that mutation.
- The pending list opens from a count on the account row, beside the account menu's own control.
- The dev server proxies `/healthz` and answers 502 when the backend is down, as a reverse proxy would.
- File bytes are stored as an `ArrayBuffer` beside the record, not as a `Blob`, and bytes no record points at are removed after an hour.
- A sent memo's files stop being shown from local bytes before the created memo is drawn, and the local URL is revoked a minute later. Views memoize the URLs they built, so revoking at once broke the picture.
- Attachment images that failed to load while the server was away are loaded again when it returns. A browser never retries a failed image by itself.
- An image placed in the text gets its ID only when its upload gets no answer, not at insertion. Online behaviour is then
  unchanged. The draft keeps that ID and the file across reloads. The file uploads with the memo.
- The view store restores a view when its query is first created and writes it when a fetch succeeds: at once, then at most
  every second, and when the page is hidden. A view the cache drops from memory stays stored.
- A rate limit is recognised by the `ErrorInfo` reason `RATE_LIMITED` and its `retry_after_seconds`, which is what the server
  sends, not by `RetryInfo`.
- The image cache is created and deleted only once the identity is known. Deciding while startup was still loading deleted it
  on every page load.
- The instance snapshot is written only once a user is known, so a visitor who never signs in, and a browser after sign-out,
  hold nothing.
- A session the server refuses to renew at startup clears the reading copy, like a session refused mid-use. A server error at
  startup (a 500, a rate limit) is treated like no answer: the session and the copy are kept, the app starts from the copy or
  shows the retry screen, and startup is tried again with a delay that grows from 2 to 60 seconds. A request repeated after a
  token refresh signs the user out only when it is answered `Unauthenticated`.
- A record is settled only by the answer to the request that carried its current text. A memo edited while its create was in
  flight, or after a lost reply, sends only locally edited fields in `UpdateMemo`. Older records with ambiguous differences
  stay in the outbox for review. Discarding a queued create undoes it if it reached the server. Discarding a rejected
  change removes only the local record, since the rejected change may be an edit of a committed memo.
  A missing local record alone never triggers a server delete.
- A rate-limit deadline follows the account on this browser across enqueues, reloads and tab changes.
- A confirmed deletion removes the memo and its relation snippets from the account's stored views, including unmounted views.
- A tab that did not send a memo refetches its memo lists when another tab's send removes the record, and drains the outbox
  itself when the other tab stops. A drain that finds the lock taken tries again after two seconds while memos wait.
- Memos another user left in the outbox are deleted after their retention time whichever comes first at startup, the user or
  the stored records.
- A kept image is deleted when its refresh is answered 403, 404 or 410. The files at the root are matched without their
  query, because the page asks for the manifest and icons with a version in it.
- When the server itself answers `Unavailable` it still counts as reachable, so the drain tries again after two seconds
  instead of waiting for the connection to return.
- The browser suite starts its server with `--rate-limit=false`. One user drives every test in under a minute, which passes
  the 600 requests a minute a user is allowed; the rate-limit test supplies the refusal itself.
- With both kinds behind it, the status names the memo that could not sync before the ones that wait, and the list shows
  them as two groups. Under one "Waiting to sync" heading a refused memo was promised a sync it would never get.
- A request that gets no answer is reported in the app's own words, not the browser's ("Failed to fetch"). Loads nobody asked
  for, such as the identity lists in Settings, say nothing while the status already shows the app is offline.
- Outbox writes that belong together commit together: an edit with the bytes it drops, a new ID with the comments that
  follow it, a removal with its files. A status (a file's progress, a refusal, an attempt) is written from what the database
  holds, not from a tab's copy, and a refusal of a request the memo has moved on from does not set the memo aside.
- A confirmed memo is removed from the outbox only as the revision that was confirmed; one edited while the caches were
  updated stays and goes out as an update. A tab reads the outbox from the database before it sends, and a file the server
  already holds is recognised by its owner alone, because the server makes a photo smaller when it strips its metadata.
- Turning "Offline reading" on keeps the account and the instance at once, not from the next start.
- A read or a write of the reading copy that began before the copy was cleared does not bring anything back, and a session
  redirect waits, up to two seconds, for the copy to be cleared before it leaves the page.
- A clearing of the reading copy leaves a mark in the browser until every part of it is gone. A page that finds the mark
  finishes the clearing before it reads or writes the copy, so a clearing cut short by leaving the page, or one whose
  deletion failed, is not left undone. A clearing is also announced to the other tabs.
- A start that is still waiting on the server when the user signs out publishes nothing, and a start that falls back to the
  kept copy uses it only for the account the server confirmed.
- The reload offer is a status row, not a toast, and reads "Memos was updated": "a new version" did not say of what.
- The reload offer works in every open tab. A tab whose new worker another tab already put in charge reloads directly.
- The status wording and marks were redesigned after a review from the user's side: see Interface. The first version said
  "Not sent yet" and "Server unreachable", showed only a red dot and a count, and hid a refusal's reason in a tooltip.
- A draft restored over a memo that changed keeps its original stamp until the user chooses. Stamping it with the memo's new
  time on restore hid the choice after one more reload.
- The browser suite serves the built app with `vite preview`, which proxies the API to a Go server started on an empty data
  directory, as a reverse proxy would. `pnpm test:offline` builds first. `PLAYWRIGHT_CHANNEL=chrome` runs an installed Chrome
  where Playwright's own browser is not downloaded.

## Alternatives considered

- **A sync engine.** Rejected for the database and deployment requirements above.
- **A CRDT as the stored format.** No official Go implementation of Yjs, Automerge or Loro exists, and the server could no
  longer read memo content for the API, MCP, search and tags.
- **TanStack DB as the client store.** It reached a 1.0 release candidate in October 2026. Its browser persistence and outbox are
  its newest parts, and its query collections fit offset-paged, server-filtered lists poorly. Worth another look after a stable
  release.
- **Persisting the whole query cache.** Rejected for the serialization cost described under Research.
- **Caching API responses in the service worker.** Possible only by switching reads to Connect GET, which puts filter
  expressions in URLs and still cannot answer a filter that was not requested before.
- **SQLite in the browser.** It needs cross-origin isolation headers or a single owner tab, which suits an app behind arbitrary
  reverse proxies poorly. IndexedDB is enough for a set of views and a queue.
- **`localStorage` for the outbox.** It is synchronous, small and cannot hold file bytes.
- **A service worker library.** `vite-plugin-pwa` with Workbox declares support for Vite 8 but documents no testing under
  Rolldown, and it was added to and removed from this repository twice. A hand-written worker avoids the dependency.
- **Automatic worker updates.** They reload the page without asking and can discard an open editor.
- **Queued reactions.** Removing a reaction needs a name the server assigns, so adding and removing one offline would have to
  be collapsed on the device. Reacting is disabled while the server is unreachable.
- **A separate offline save path.** Rejected because the failure it does not cover, a save that fails while the browser reports
  online, is the one comparable apps lost data to.

## Target and next steps

This design is the first stage of offline mode. It is not where offline mode is meant to end.

### The target

**Everything of the user's own works without the server, and the server stays the source of truth.** With no connection a user
can read, search and filter all of their memos, write new ones, and edit, delete, pin and archive the ones they have. Changes
wait on the device and are applied when the server answers. When a memo changed in two places, the user chooses which version
to keep.

This is the level of a personal notes app such as Apple Notes or Google Keep. It is not the model of Linear, where the whole
workspace lives in the browser and a sync engine merges every change.

| | This design | The target | Never |
| --- | --- | --- | --- |
| Reading | Views opened on this device | All of the user's own memos and their comments | |
| Search, tags, calendar, saved views | Only views opened before | Answered on the device, for the user's own memos | |
| New memos and comments | Queued | Queued | |
| Edit, delete, pin, archive | Paused; an unfinished edit is kept as a draft | Queued, for the user's own memos | |
| The same memo changed in two places | Cannot happen: offline only adds | The user chooses which to keep | Merged automatically |
| Other people's memos | Views opened before | Views opened before | Downloaded in full |
| Administration, sharing, membership, AI features | Online only | Online only | Offline |
| Several people editing one memo at once | | | Live co-editing, CRDTs |

Three reasons the target stops short of a sync engine:

- Memos are short and almost always written by one person, and most of what happens to them is adding. Two devices rarely
  change the same memo, so asking the user is enough when they do. A sync engine pays for itself where a team changes the same
  records, field by field, all day.
- A sync engine makes the server the hard part. Memos runs on SQLite, MySQL and PostgreSQL for the people who host it, and the
  API, the MCP server and other clients write to it directly. Every one of them would have to speak the sync protocol or go
  through it.
- Most of what makes a local-first app feel instant comes from having the data on the device. The target has that without
  the merge machinery.

### What every later step keeps

- The server decides. The device never holds the only accepted version of anything except what waits in the outbox.
- A change is written to the outbox before any network call, and removed only when the server confirms it.
- A local change is never thrown away without the user choosing to, whether the server refused it or it lost to another change.
- Only a refusal ends a session or sets a change aside. No answer changes nothing.
- Signing out leaves nothing of the account in the browser.
- Plain HTTP keeps working online, as it does today.
- The words stay the same: Offline, Saved on this device, Couldn't sync.

### Next steps

In order. Each step is useful by itself, and each one that changes the schema or the API gets its own design before any code.

| Step | What the user gets | Server | Web app |
| --- | --- | --- | --- |
| 1. Revision check | Two devices no longer overwrite each other silently, online or not | A revision on each memo that the server assigns. Update and delete take the revision the client started from and refuse a stale one. Clients may omit it | An edit sends the revision it started from. A refusal opens the choice that edit drafts already use |
| 2. The whole library on the device | Every memo of the user's own is readable offline, not only the ones opened here | A change sequence, records of deletions and of lost access, and a read of what changed since a given point, on all three databases | A background download of the user's own memos, then only the changes. One local store for them in place of a record per view. A size budget and the rule for what is dropped first |
| 3. Answers from the device | Search, tags, the calendar and saved views work offline, and at once online | None | The filter rules a second time, in the browser, held to the server's by one shared set of cases |
| 4. Changes to existing memos | Edit, delete, pin and archive offline | None beyond step 1 | Update and delete records in the outbox, each carrying its revision; several changes to one memo folded into one; the choice when the server refuses a stale one |

Step 1 comes first and stands alone: it fixes a problem that exists today, protects against writes made through the API and
the MCP server, and shows how often devices collide before anything is built on the answer. Step 3 needs step 2. Step 4 needs
step 1, and is only worth much once step 2 has put the memos on the device.

This design already holds what those steps build on: the outbox with its ordering, retries and refusals; the judgement of
whether the server is answering; the app starting with no network; the status vocabulary; and the choice between a draft and
the memo that changed under it.

### Smaller additions

Independent of the steps above, and not planned:

- **Reactions offline**, queued like comments. They are disabled while unreachable today.
- **Sending while the app is closed**, where a browser supports it. It can only ever be a bonus: the outbox must drain without it.
- **A queued edit of a memo that is still in the outbox**, beyond replacing its record.

### Open questions for the target

- How much of a memo's files the library holds: thumbnails only, images up to a size, or what the user picks.
- How large the library may grow on a phone, and what a user is told when it is trimmed.
- Whether a Space's memos count as the user's own for the library, or stay a copy of what was opened.
- What a second account on the same browser keeps, now that it would be a whole library and not a few views.

## Decisions

All made on 2026-11-29.

| Question | Decision | Passed over |
| --- | --- | --- |
| Scope | Reading copy and capture queue | A full local replica; a reading copy alone |
| Reading copy by default | On, with a per-browser switch | Opt in per device |
| Service worker tooling | Hand-written worker with a build step that lists the files | `vite-plugin-pwa`; deciding after a trial of both |
| Attachments in the reading copy | Thumbnails, and images the user opened, up to 5 MB each | Thumbnails only; everything viewed |
| Reactions offline | Not queued; disabled while unreachable | Queued like comments |
| Interface placement | As listed under Interface | Leaving it open until the interface work starts |
| Retention | 30 days for the reading copy, 3 days before an unsent item is called out, 5 attempts for an unclear failure | 7 days for the reading copy |
| Another user's unsent items | Kept hidden, deleted after 30 days | Deleted when a different user signs in |
| No account snapshot and no server | A retry screen | The sign-in page, as today |
| Plain HTTP | The device switch is shown disabled with the reason | No notice in the app |
| Where offline mode ends | Everything of the user's own works offline, the server stays the source of truth, and the user settles a conflict. See [Target and next steps](#target-and-next-steps) | A sync engine in the manner of Linear; stopping at this design |

Still to be measured at implementation time: which files the precache holds, and how many view records the reading copy keeps.
