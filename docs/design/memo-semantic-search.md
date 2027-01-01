# Memo Semantic Search Design

Status: Proposed

Date: 2026-12-01

Existing domain language: [Memos context](../../CONTEXT.md)

Related: [API Abuse Controls](api-abuse-controls.md) for the per-user rate limit,
[Declarative Configuration](declarative-configuration.md) for the AI setting,
[Memo Attachment and Image Filters](memo-attachment-filters.md) for the background rebuild this design borrows its shape from.

## Summary

Search matches words. A search for "dentist" does not find the memo that says "root canal booked for Friday".

This design uses AI to make search find more. An AI provider turns a piece of text into a list of numbers, an embedding, and texts
about the same thing get similar numbers. The server stores one embedding per memo, and a semantic search compares a query with them.

It has three parts:

- **Semantic search.** One new call, `MemoService.SemanticSearchMemos`, takes a phrase or a natural-language description and returns
  the memos closest to it in meaning, closest first. It is a paged list with the same access rules and filters as `ListMemos`.
- **Index.** One new table, `memo_embedding`, holds each memo's embedding as raw bytes. It uses only ordinary column types, so it is
  the same on SQLite, MySQL, MariaDB and PostgreSQL and needs no database extension.
- **Indexer.** A background loop keeps the table in step with the memo table. A save never waits for it.

In the web app, Quick Find offers it as one extra row under the search field, "Find memos about “…”", marked AI.
Enter still runs today's word search.

The call is off until an administrator picks a provider and a model for it. With it off, the call is refused, Quick Find shows no
extra row, and nothing else in this design runs. Word search stays where it is today, in `ListMemos` with a `content.contains`
filter, and does not change.

The choices that shaped this design are listed under [Decisions](#decisions).

## Current state

There is no search call. A search is `ListMemos` with a `filter`: the web app's Quick Find splits what was typed into words and
sends one `content.contains` term per word, joined with the other active filters. The server matches each term as a case-folded
substring and returns the memos newest first, paged. An MCP client searches the same way through the `ListMemos` tool.

## Goals

- A signed-in user can find memos that are about a phrase without containing its words.
- Word search is untouched. It stays in `ListMemos` and never waits for, or fails because of, the AI provider.
- No behavior is implemented twice: the new call does not match words.
- Results obey the same visibility rules and filters as `ListMemos`. The index cannot widen what a caller sees.
- Saving, editing and deleting a memo are as fast and as reliable as today, whatever the provider is doing.
- The index repairs itself after a crash, a provider outage, a model change or a restore from backup, with no admin command.
- The same schema and the same queries work on every supported database, as installed.
- The API follows the AIP rules for search methods and pagination, and its fields match `ListMemosRequest` where they mean the same.
- An instance with the feature off pays nothing: no index, no memory, no provider calls.

## Non-goals

- Changing word search: no relevance ranking, no full-text index, and no word matching in the new call.
- One call that returns word matches and matches by meaning together. See [Alternatives considered](#alternatives-considered).
- Answers, summaries or chat. The call returns memos.
- Text inside images, audio or other attachments.
- Several embeddings per memo. A long memo is represented by its beginning.
- A database-native vector index. The design leaves a seam for one; see [Native vector indexes later](#native-vector-indexes-later).
- A choice per user. The administrator decides for the instance.
- Memos close to a given memo. See [Future work](#future-work).
- A choice of search mode in Quick Find or in the feed. See [Web app](#web-app).

## First version

The first version is the server side and what is needed to run and try it:

- `SemanticSearchMemos`, the index and the indexer.
- The embedding capability in Settings → AI, with the progress of the index and a "Try it" box.
- The MCP tool.

It is built in two steps: the server side above first, then search in the web app as described under [Web app](#web-app).

## Research

Read from each product's schema, source or API reference on 2026-12-01.

### Where embeddings are stored

| Approach | Products | What it shows |
| --- | --- | --- |
| Plain table, compared in the application | SiYuan (`block_embeddings`), the `llm` tool (`embeddings`), Joplin's Jarvis plugin, Trilium (`note_embeddings`, removed) | Works on a plain database. A full comparison per search is fine for tens of thousands of items. |
| The database's own vector type | Immich, AFFiNE, AppFlowy Cloud, Khoj, Discourse AI, the Mattermost agents plugin | Every one is PostgreSQL with pgvector. A missing or mismatched extension is their most reported upgrade failure. |
| An index file beside the application | Open WebUI, AnythingLLM, Blinko, Paperless-ngx | No second service, but a second thing to back up, single-writer, and gone when the local disk is. |
| An external search service | Karakeep, Dify, LibreChat | Scales and survives redeploys, at the cost of another service to run and upgrade. |

No product in the survey keeps a vector index on SQLite, MySQL and PostgreSQL at once. Three findings shaped the columns:

- Products that record the model only in settings (Immich, Open WebUI, AnythingLLM) fail on a model change: empty results, dimension
  errors, or a forced wipe. Products that record it per row (Discourse AI, Khoj, SiYuan) do not.
- Products that keep a digest of the indexed text (`llm`, Khoj, Discourse AI, AppFlowy Cloud) skip unchanged items. Those that do not
  either re-send everything or cannot tell.
- SiYuan, a Go application, ships this design without a queue table: pending work is "rows missing from the index", and a failure is
  an empty row. Trilium kept a queue table and removed the whole feature after its device sync looped on these tables, a problem a
  single server does not have.

What each engine can do natively:

| Engine | Native vectors |
| --- | --- |
| SQLite | None in core. The pinned driver bundles the `sqlite-vec` extension, which its authors label pre-1.0. |
| MySQL | A `VECTOR` type from 9.0, but no distance function and no vector index in the community edition. |
| MariaDB | A `VECTOR` type, distance functions and an index from 11.7. Not in 11.4, the tested version. Function names differ from MySQL's. |
| PostgreSQL | Through pgvector only, which is installed separately and needs a superuser to enable. |

### How search by meaning is exposed

| Design | Products |
| --- | --- |
| A separate call | Linear (`semanticSearch`, a natural-language query beside its ordinary list queries), Immich, Discourse AI, Outline |
| A flag or mode on the search call | Blinko (`isUseAiQuery`, default off), Karakeep (`searchMode`: `fts`, `semantic`, `hybrid`), Azure AI Search (`queryType=semantic`) |
| The instance setting alone | Algolia (`mode` on the index), Joplin |

Four findings shaped the call:

- Linear keeps `semanticSearch` as its own query, taking a natural-language description, beside the queries that list and filter.
  This design follows that split and takes its name from it.
- Blinko's flag replaces word search with AI results, so turning it on loses exact matches and paging. Here word search is a
  different call and is not touched.
- AIP-158 requires a method that returns a collection to page from the start. Linear's result list is bounded and not paged; this
  call pages.
- Google's own search requests name the search text `query` and put it before the paging fields (Resource Manager, Cloud Asset,
  Data Catalog), and most search responses return the items themselves with a page token.

## Behavior

**The query.** A phrase or a natural-language description, from 1 to 1024 characters. It is used whole; it is not split into words.

**What comes back.** The memos closest to the query in meaning, closest first, among those the caller may see and that pass the
filter. Memos below a minimum closeness are left out, so the list ends where memos stop being close enough, and it can be empty.

**Words.** The call does not look for words. A memo that contains the query's words is usually close to it in meaning and so usually
appears, but that is not guaranteed, and exact tokens such as an order number or an unusual name are the job of word search. A client
that shows both drops from this call's results the memos it already shows as word matches.

**Paging.** As in `ListMemos`: `page_size`, `page_token` and `next_page_token`, with the same default and maximum.

**Who can call it.** A signed-in caller, on an instance with the embedding capability set. A signed-out caller is refused with
`UNAUTHENTICATED`, so an anonymous visitor cannot cause provider calls. With the capability unset the call fails with
`FAILED_PRECONDITION`. `InstanceProfile.AIFeatures.semantic_search` tells a client whether to offer it.

**Provider failure.** The call fails with the same AI failure reasons as `AIService.SuggestTags`. Word search is a different call
and is unaffected.

**What is indexed.** Every memo row: memos, comments, archived memos and memos in Spaces. The indexed text is the memo's Markdown
content, trimmed, and cut to 2,000 characters, a length that fits every supported model. A memo with no text is recorded as having
nothing to index.

**When a memo becomes findable.** A new or edited memo is found by word search at once and by semantic search a few seconds later,
once the indexer has processed it. During the first catch-up, semantic search uses whatever is indexed so far.

**Turning it on.** Setting the embedding capability starts the first catch-up. Progress is visible to the administrator.

**Changing the model.** Every row becomes stale and is replaced as the indexer reaches it. Semantic search uses only rows made with
the current model, so results thin out and fill back in. Nothing is wiped by hand.

**Turning it off.** Unsetting the capability deletes every row.

## Storage

One table, the same on every driver.

```sql
CREATE TABLE memo_embedding (
  memo_id INTEGER NOT NULL PRIMARY KEY,
  model TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  embedding BLOB NOT NULL,
  memo_updated_ts BIGINT NOT NULL
);
```

| Column | Holds | Why |
| --- | --- | --- |
| `memo_id` | The memo's ID | One row per memo. Re-indexing replaces the row. |
| `model` | The identity of what produced the embedding: the indexer's text version, provider type, resolved endpoint and model name, joined, such as `v1\|OPENAI\|https://api.openai.com/v1\|text-embedding-3-small` | Embeddings from different models, or from the same model name on a different service, are never compared. A change makes every row stale, so bumping the text version re-indexes everything once. |
| `content_hash` | SHA-256, in hex, of the indexed text | Tells "the text changed" from "the memo was pinned or re-shared", so unchanged text is never sent again. |
| `embedding` | The numbers as little-endian 32-bit floats, scaled to unit length. Empty when there is nothing to index | Unit length makes closeness a dot product. The length of the value is the dimension, so no dimension column is needed. |
| `memo_updated_ts` | The memo's `updated_ts` when it was indexed | Lets one SQL query find memos edited while the server was down. |

Column types per driver: `embedding` is `BLOB` on SQLite, `MEDIUMBLOB` on MySQL and `BYTEA` on PostgreSQL, the same three as
`attachment.blob`. On MySQL `content_hash` is `CHAR(64)`; the other text columns are `TEXT`. A 768-number embedding is about 3 KB,
a 1536-number one about 6 KB.

What the table does not hold:

- **No visibility, creator or Space.** Access is always read from the memo table at search time, so a visibility change needs no
  re-indexing and the index cannot disagree with it.
- **No copy of the text.**
- **No queue or status columns.** Pending work is computed, not stored.

The table has no index beyond its primary key and no foreign key; the indexer removes rows whose memo is gone. It is derived data:
it can be dropped and rebuilt at any time, and it is not part of the memo archive.

## Indexer

A new package, `core/memoembedding`, owns the indexed-text rule, the hash, the encoding and a `Runner`. The server starts the runner
with its other background jobs and stops it on shutdown.

**Triggers.** The runner makes a pass when the server starts, when a memo is created or edited, when the AI setting changes, and on
a timer that retries after failures. A save trigger names the memo that changed; the others only wake the runner. Triggers are kept
in memory and are not the record of pending work: after a crash, the next pass finds the work by comparing tables.

**One pass.**

1. Read the AI setting. If the capability is unset, delete every row and stop.
2. Delete rows whose memo no longer exists. Memos are deleted on several paths, including user and Space deletion, and this one sweep
   covers them all.
3. Select memos that need work, in ID order, a batch at a time, and add the memos named by save triggers:

   ```sql
   SELECT m.id FROM memo m LEFT JOIN memo_embedding e ON e.memo_id = m.id
   WHERE e.memo_id IS NULL OR e.model <> ? OR e.memo_updated_ts <> m.updated_ts
   ```

4. For each selected memo, compute the hash of its text. If the row already has that hash and the current model, only
   `memo_updated_ts` is updated. If the text is empty, an empty row is written. Otherwise the text joins the next provider call.
5. Send the texts to the provider in one call per batch and write one row per memo.
6. Repeat until the selection is empty.

**Failures.** A failure of the provider as a whole (unreachable, unauthorized, over its rate) ends the pass. The runner waits, with
a delay that grows up to a ceiling, and records the reason for the status call. A batch the provider refuses as invalid is retried
one memo at a time, and a memo refused alone gets an empty row, so one bad memo cannot stall the rest. It is tried again when its
text changes.

**Concurrency.** A row is written with the `updated_ts` that was read with the text. If the memo changed in between, its own save
trigger names it and the next pass checks it by hash. The runner is one goroutine, so passes never overlap.

**Known limit.** `updated_ts` has one-second resolution, and a client may set a memo's update time itself, so an edit can leave it
unchanged. Such an edit is caught by its save trigger. If the server stops before the runner acts on that trigger, the row stays
stale until the memo changes again. Bumping the indexer's text version repairs every row.

**More than one server process.** Two processes on one database both index. The table stays correct, but work is duplicated and each
process sees the other's rows only after a restart. A single process is assumed, as elsewhere in the server.

## Search

`SemanticSearchMemos` runs these steps:

1. Resolve the caller's access scope exactly as `ListMemos` does, and validate the filter the same way.
2. Charge the per-user rate limit and get the embedding of the query from the provider.
3. List the IDs of the memos that pass the scope, the state and the filter. `Store.ListMemoIDs` gains a `FindMemo` argument for this.
4. Score those IDs against the query's embedding, keep the ones at or above the minimum closeness, and order them closest first.
5. Take the requested page of that order, load its memos, and convert them as `ListMemos` does.

The page token records the offset in the ordered list. A later page repeats the steps, so a memo indexed or edited between two pages
can shift the order; a client that needs a stable list reads one page.

Scoring reads from an in-process copy of the table for the current model, loaded on the first search and kept current by the runner
as it writes and deletes. It costs four bytes per number per memo: about 30 MB for 10,000 memos at 768 numbers. Rows whose length
differs from the query's embedding are skipped.

Scoring sits behind one small interface that takes an embedding, candidate IDs and a minimum closeness, and returns IDs in order.
The in-process scan is its only implementation.

The embedding of a query is kept for a short time, keyed by model and query, so paging or repeating a search does not call the
provider again.

**Limits.** Each call is charged to a new per-user rate limit scope, `semantic_search_user`, beside `transcribe_user` and
`suggest_tags_user`. A query outside 1 to 1024 characters is refused with `INVALID_ARGUMENT`.

## API

### MemoService

```proto
// SemanticSearchMemos lists the memos closest in meaning to a phrase or a
// natural-language description, closest first, among the memos the caller can
// read. It does not match words; use ListMemos with a content.contains filter
// for that. Requires authentication and an embedding model on the instance.
rpc SemanticSearchMemos(SemanticSearchMemosRequest) returns (SemanticSearchMemosResponse) {
  option (google.api.http) = {get: "/api/memos:semanticSearch"};
  option (google.api.method_signature) = "query";
}

// Request message for MemoService.SemanticSearchMemos.
message SemanticSearchMemosRequest {
  // Required. A phrase or a natural-language description of what to find, from
  // 1 to 1024 characters.
  string query = 1 [(google.api.field_behavior) = REQUIRED];

  // Optional. The maximum number of memos to return. The service may return
  // fewer. Defaults to 50; values above 1000 are coerced to 1000.
  int32 page_size = 2 [(google.api.field_behavior) = OPTIONAL];

  // Optional. A page token from a previous call. Provide it to retrieve the
  // next page.
  string page_token = 3 [(google.api.field_behavior) = OPTIONAL];

  // Optional. A CEL expression to filter memos, in the same grammar and with
  // the same fields as ListMemosRequest.filter.
  string filter = 4 [(google.api.field_behavior) = OPTIONAL];

  // Optional. The state of the memos to search. Defaults to NORMAL. Set to
  // ARCHIVED to search the caller's own archived memos.
  State state = 5 [(google.api.field_behavior) = OPTIONAL];

  // Optional. How much of each memo to return. Defaults to
  // MEMO_RESPONSE_VIEW_FULL. Set to MEMO_RESPONSE_VIEW_SUMMARY to browse many
  // memos cheaply: content, attachments, relations, and reactions are returned
  // empty, and snippet carries the start of the content.
  MemoResponseView view = 6 [(google.api.field_behavior) = OPTIONAL];
}

// Response message for MemoService.SemanticSearchMemos.
message SemanticSearchMemosResponse {
  // The memos, closest to the query in meaning first.
  repeated Memo memos = 1;

  // A token to retrieve the next page. Empty when there are no more pages.
  string next_page_token = 2;
}
```

How the request follows the rules it is held to:

| Field | AIP | Existing API |
| --- | --- | --- |
| `query` | The standard field name for the search text of a search method | No `query` field exists yet |
| `page_size`, `page_token` | AIP-158 names and types; neither is required | The wording, default and maximum of `ListMemosRequest` |
| `filter` | AIP-160 allows it on search methods as well as lists | The `ListMemos` grammar, so one filter works in both calls |
| `state` | Not an AIP field | Copied from `ListMemosRequest`, with the same meaning |
| `view` | AIP-157 name for a partial response | Shared with `ListMemosRequest`, with the same meaning |
| Order | Search text first, then paging | `proto/api/README.md`: payload, then `page_size`, `page_token`, `filter`, other options |

Left out on purpose: `order_by`, because the results have one meaningful order; `show_deleted`, which `ListMemosRequest` carries but
the server ignores; and `parent`, because memos are a top-level collection.

The response has the shape of `ListMemosResponse`.

### The AI setting and AIService

- `AICapabilityKind` gains `EMBEDDING`, and the provider types that offer embeddings list it in `ListAIProviderTypes`.
- The stored and API AI settings gain `embedding`, an `EmbeddingConfig` with a provider ID and a model, validated and checked on save
  like `text_generation`. Unset means off.
- `InstanceProfile.AIFeatures` gains `semantic_search`, true when the capability names an existing provider and a model.
- `AIService.GetEmbeddingIndexStatus`, for administrators, returns the number of memos, the number indexed with the current model,
  and the reason and time of the last provider failure.

Every change is additive, so nothing is recorded in `proto/api/CHANGELOG.md`. `ListMemos` does not change.

## Schema change

A migration for each of the three drivers, `26.12/00__add_memo_embedding.sql`, creates `memo_embedding` with `CREATE TABLE IF NOT
EXISTS`, so a MySQL migration interrupted after its implicit commit can be retried. Each `LATEST.sql` gains the same table. No
existing table changes.

## Other changes

- **`provider/ai`.** A third capability, `embedding`, in the catalog, and `Embed(ctx, provider, model, texts)`, which returns one
  embedding per text in order. It uses the client libraries already in the module.
- **Declarative configuration.** The `embedding` field arrives with the API message, so configuration files can set it with no
  further work.
- **MCP.** `MemoService_SemanticSearchMemos` joins the curated tool list as `memo_semantic_search_memos`. An assistant then has two
  tools: `memo_list_memos` for words and filters, and this one for meaning. No eval is added: the evals run against a freshly seeded
  instance, which has no embedding model.
- **Memo archive.** Unchanged. Embeddings are not exported or imported; imported memos are indexed like any others.
- **Offline.** The web app's reading copy and outbox are unchanged. Semantic search needs the server.

## Web app

### Settings

Settings → AI gains a third capability beside transcription and tag suggestions: a provider, a model, the progress of the index, the
last failure if there is one, and a "Try it" box that runs a query through `SemanticSearchMemos`. The setting says in plain words
that turning it on sends the text of every memo on the instance, private ones included, to the chosen provider.

### Starting a search

Quick Find keeps its field, its Text and Expression switch, and its ↵ button. Once something is typed in Text mode, one row appears
under the field: **Find memos about “dentist”**, with an "AI" label (the outline Badge, so it stays readable when the row is
highlighted). The row quotes the whole phrase, which is what `SemanticSearchMemos` receives; the word search still matches each word
on its own.

- Enter and the ↵ button run today's word search. Nothing reaches the AI provider unless the row is picked.
- ↓ highlights the row and Enter runs it; a click or tap runs it too. Escape closes the dialog. Enter while an input method is
  composing does nothing.
- The field is a combobox that owns a listbox with one option, and `aria-activedescendant` names the highlighted row. The highlight
  follows pointer movement, never a pointer resting over the row. On a touch screen the row is 44px tall.
- The row shows only for a signed-in person, on an instance where `InstanceProfile.AIFeatures.semantic_search` is true, in Text mode.

### Results

The feed lists the results with the existing memo cards, closest first, without word highlights. The search chip reads **About
“dentist”** with the same AI label, so the results stay marked after the dialog closes; clicking it reopens Quick Find with the
words. While the call runs, the feed shows its own placeholder cards. When results arrive, a polite live region announces the count,
such as "4 memos about dentist".

A word search that finds nothing offers the other search on its empty line:
**No matching memos · Find memos about “teeth” · Clear filters**.
A search about something that matches nothing ends with **No memos about “volcano”**.

### Failures

The feed's existing error block shows the failure. Its words follow the cause, and it offers only an action that can fix it.

| Cause | Words | Action |
| --- | --- | --- |
| The provider is unreachable, slow or failing | AI search didn’t respond · Try again in a moment. | Retry |
| The key, model or credit is wrong, seen by an administrator | AI search isn’t set up correctly · The AI provider refused the request. Check the provider and model. | Open AI settings |
| The same, seen by anyone else | AI search isn’t available right now | None |
| The per-user hourly limit | You’ve run many AI searches this hour · Try again later, or search by word. | None |

The cause comes from the error: `RESOURCE_EXHAUSTED` is the hourly limit, the AI failure reasons of `newAIFailureError` tell a
setup problem from an outage.

### When AI is not set up

Quick Find shows no extra row and the feed looks as it does today. The one exception is for administrators: a word search that
finds nothing adds **Set up AI search** to its empty line, which opens Settings → AI. Nothing else points at a feature that is off.

### Wording

| Place | Words |
| --- | --- |
| Row in Quick Find | Find memos about “dentist” [AI] |
| Search chip | About “dentist” [AI] |
| No word matches | No matching memos · Find memos about “teeth” · Clear filters |
| Nothing found by subject | No memos about “volcano” |
| AI not set up, administrator | No matching memos · Clear filters · Set up AI search |

The interface never says "semantic", "embedding" or "meaning". It says "about" for the subject search, and "AI" where the search
uses the provider.

## Cost

The cost is the provider's charge for input text, counted in tokens. A memo of about 150 English words is about 200 tokens.

| Event | Tokens |
| --- | --- |
| First catch-up | The indexed text of every memo, once. About 2 million for 10,000 such memos |
| A memo is created, or its text changes | That memo's text |
| A memo is pinned, moved or re-shared | None |
| A word search (`ListMemos`) | None |
| A semantic search | The query, about 10 for a short phrase |
| The model changes | The first catch-up again |

The existing limits on memo count and memo size bound the indexing cost per user.

## Upgrade and rollback

Upgrading creates an empty table and does nothing else until an administrator sets the capability. Rolling back to a version without
this design leaves an unused table behind. Restoring a database backup needs no extra step: the first pass after the restore
reconciles the table with the restored memos.

## Verification

- `provider/ai`: `Embed` against a recorded response for each client family, including order, batch failure and refusal.
- `core/memoembedding`: the text rule, the hash, the encoding round trip, and the runner against a fake provider: first catch-up,
  an edit, a metadata-only edit that makes no provider call, a model change, the capability turned off, orphan removal, a provider
  outage followed by recovery, and a single refused memo.
- `store`: the new table and queries on all three drivers and on MariaDB.
- `server/api/test`: `SemanticSearchMemos` for each visibility, for a Space member and a non-member, for archived memos, with a
  filter, across pages, signed out, with the capability off, with the provider failing, over the rate limit, and with an empty and
  an over-long query.
- A closeness check on a fixed set of memos and queries, used to choose the minimum closeness.
- Web app: unit tests for the row's visibility rules and the failure copy by cause, the locale parity test, and a check in the real
  app of keyboard, pointer and screen-reader behavior in Quick Find.
- A benchmark of the in-process scan at 10,000, 100,000 and 1,000,000 embeddings. SiYuan reported a search taking about 50 seconds
  at roughly 195,000 blocks during development, attributed to scanning vectors stored as text from the database on every query.
  This design scans packed numbers held in memory, but its own numbers must be measured before a supported size is stated.

## Implementation notes

Recorded on 2026-12-01 while building the first version.

- **Provider types.** Embeddings are offered by OpenAI (suggested `text-embedding-3-small`), Gemini (`gemini-embedding-001`, with
  the document and query task types), OpenRouter (`openai/text-embedding-3-small`), Ollama and OpenAI-compatible services, all
  through the OpenAI embeddings API except Gemini. Anthropic, DeepSeek and Anthropic-compatible services have no embeddings API.
- **Where the code lives.** `provider/ai/embed.go` calls the provider; `core/memoembedding` holds the text rule, the encoding, the
  in-process index and the `Runner`; `server/api/memo_service_semantic_search.go` and `server/api/ai_service_embedding.go` hold the
  two calls. The API service creates the runner and the server runs it with its other background jobs.
- **Shared query code.** Each driver's memo `WHERE` builder moved out of `ListMemos` into `memoWhere`, which `ListMemos` and
  `ListMemoIDs` both use, and the batch memo conversion moved out of the `ListMemos` handler into `convertMemosFromStore`, which
  semantic search reuses.
- **Minimum closeness.** `MinScore` is 0.3 as a cosine similarity. It is provisional: no real model was available to check it.
- **Embedding size.** The suggested Gemini model returns 3,072 numbers by default, four times the memory and scan time of a
  768-number model.
- **Rate limit.** `semantic_search_user` allows 120 searches per user per hour.
- **Scan cost.** On an Apple M1, one search scores 10,000 memos at 768 numbers in about 8 ms and 100,000 in about 100 ms. A
  million took about 3 seconds and 3 GB, so the in-process scan serves an instance up to roughly 100,000 memos.

## Native vector indexes later

A database-native index can be added for one engine without changing this design's table, setting or API. It would be a second
implementation of the scoring interface, chosen at startup when the engine supports it, with the in-process scan kept as the
fallback. The stored bytes convert locally, so nothing is sent to the provider again.

It is not free. A native index returns the nearest rows before the access scope and filter apply, so it must over-fetch or scan
within the filtered set. A native column fixes the number of dimensions, so a model with a different size alters the column. And a
column that exists only when an extension is present does not fit the rule that fresh-install SQL and migrations stay equivalent.

## Future work

- **Memos close to a memo.** A list for the memo detail page, from the memo's stored embedding and with no provider call. It would
  be its own call, since it does not take a query.
- **Text from attachments.** Indexing words found in images and audio along with the memo's own text.
- **A choice per user.** Letting a user on a shared instance keep their memos out of the index.

## Alternatives considered

Storage:

- **The database's own vector type on each engine.** Three implementations instead of one, unavailable on the tested MariaDB and on
  MySQL's community edition, and dependent on a separately installed extension on PostgreSQL.
- **An index file beside the server.** One implementation for every database, but the file is lost with the local disk when the
  database is remote, and rebuilding it means paying for every memo again unless the embeddings are also in the database.
- **An external search service.** A second service to run, back up and upgrade.
- **A queue table.** It records work that the two tables already imply, and it can disagree with them after a crash or a restore.
- **Several embeddings per memo.** Better recall on long documents, at the cost of a compound key, a splitting rule and several rows
  to keep in step. Memos are short.
- **Recording the model in settings only.** Simpler, but rows from two models cannot be told apart during a change.
- **Comparing by update time only.** Every pin, move or visibility change would re-send the memo's text.
- **Storing embeddings on the memo row.** Memo rows are read on every list; a few kilobytes each would slow all of it.

Web app, each mocked on the real app and judged against the emil design skills:

- **Results added under the word matches by themselves.** The extra group was easy to miss, and every search called the provider.
- **A "Search by meaning" button after the word matches.** The choice sat at the end of the results, where people have stopped
  reading.
- **An Exact / Similar switch beside the search chip.** A second mode control in a second place.
- **A Text / Meaning mode in Quick Find.** People don't know what a "meaning" search is; labels must say what you get.
- **Two rows, "Memos with …" and "Memos about …".** The first repeated what Enter already does, and "with “root canal”"
  promised a phrase match the word search doesn't make.
- **A disabled row when AI is off.** It points at a feature most people can't turn on.

API:

- **One `SearchMemos` call that returns word matches and then matches by meaning.** Its word matches would be what `ListMemos`
  already returns for the same `content.contains` terms: two implementations of one behavior that must stay identical.
- **Word matching inside the call, as Linear's `semanticSearch` does.** It would make the call complete on its own, and it is the
  same duplication.
- **A flag or mode on a search call.** There is no search call to put it on; search is `ListMemos` with a filter.
- **A filter term such as `content.similar_to(...)` in `ListMemos`.** No new call, and it would work in saved Views. But results
  would come in date order and not closest first, a list could fail because of the AI provider, and a filter that needs a provider
  call does not fit filters that compile to SQL.
- **A `query` field on `ListMemos`.** Two ways to search by word inside one call.
- **A bounded list with no page token, as Linear returns.** AIP-158 requires paging from the start, and adding it later is a
  breaking change.
- **A fixed cap on the number of results.** It fights with paging. The minimum closeness ends the list.
- **A result message that wraps each memo.** There is no per-result fact to carry. The cost of leaving it out is a breaking change
  if per-result details are wanted later.

## Open questions

- **An unfinished index.** During the first catch-up, results are quietly incomplete, and only administrators can read the
  progress. Telling everyone needs a status that non-administrators may read.
- **The minimum closeness.** It differs per model and needs the closeness check above on real memos.

## Decisions

All made on 2026-12-01.

| Question | Decision | Passed over |
| --- | --- | --- |
| Storage | A plain table, compared in the server | Each database's own vector type; an index file; an external search service |
| What the feature is | AI makes search find more | A separate "related memos" feature |
| The call | A separate `SemanticSearchMemos` beside `ListMemos` | One `SearchMemos` returning word matches and matches by meaning; a flag on a search call; a filter term |
| Request and response | `query`, paging, `filter` and `state`; a plain list of memos with a page token | A bounded list with no token; a result message with a match type |
| Matching | By meaning only | Word matching inside the call |
| Who turns it on | The administrator, for the instance, off by default | A choice per user in the first version |
| First version | The server side first, then search in the web app | Both at once |
| Where the search starts | One row under the Quick Find field, "Find memos about “…”" | Results added by themselves; a button after the results; an Exact / Similar switch in the feed; a mode in Quick Find; two rows |
| Marking AI | A plain "AI" label on the row and the chip | No mark; a sparkle icon |
| AI not set up | No row; administrators get "Set up AI search" on an empty word search | A disabled row; a prompt on every search |
