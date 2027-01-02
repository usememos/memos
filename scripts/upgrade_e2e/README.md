# Upgrade end-to-end test

`scripts/upgrade_e2e_test.sh` upgrades a realistic instance from the previous stable release to the current worktree
and checks the result through the REST API, on each supported database.

```bash
./scripts/upgrade_e2e_test.sh                # SQLite, about a minute
./scripts/upgrade_e2e_test.sh all            # SQLite, PostgreSQL, MySQL and MariaDB; needs Docker
./scripts/upgrade_e2e_test.sh --previous-tag 26.11.3 postgres
```

It needs `curl`, `git`, `go`, `jq`, `python3`, `sqlite3` and `unzip`, and Docker for the database targets. It runs by
hand; no workflow calls it.

## What a run does

For each target:

1. Builds the previous release from its tag and the current worktree, both as native binaries.
2. Starts the previous release on an empty database and fills it through the API (`seed.sh`): four users with access
   tokens, memos, comments, reactions, a relation, attachments, a share link, three Spaces with members and an open
   invitation, a saved view, a webhook, user settings, AI providers, an identity provider, and password sign-in turned
   off.
3. Saves everything those users can read (`snapshot.sh`), stops the server, starts the current build on the same
   database, and saves it again. The two snapshots must be equal, apart from changes the release made on purpose.
4. Runs `checks.sh` against the upgraded instance.
5. Compares the upgraded schema with the schema of a fresh install of the current build.
6. On SQLite, starts the previous release on the upgraded database and expects it to refuse.

A mock AI provider (`mock_ai.py`) answers model, chat and embedding requests and logs the paths it was called on. Its
embeddings sort text into a few fixed topics, which is enough to test search by meaning without a real model.

## How it relates to the other upgrade tests

- `store/test` (`TestMigration*`, `TestUpgrade*`, `TestFreshInstall`) checks migrations and stored rows per driver.
- `scripts/release_smoke_test.sh` checks that the release image installs and upgrades with one memo.
- This test sits above both: it reads and writes through the API with data of every kind, so it catches a change that
  migrates cleanly but reads back differently, behaves differently on one database, or breaks across the gateway.

## Keeping it current

- `checks.sh` describes how the current build behaves. A change that alters that on purpose changes the check with it.
  Keep it to what only shows end to end; the rules of a single handler belong in the Go tests.
- `seed.sh` only sends requests the previous release accepts. When a later release changes one of them, seed with the
  form both releases take.
- A release that changes what the API returns for existing data, such as a corrected snippet, lists the affected
  snapshot lines in `expected_changes` in `scripts/upgrade_e2e_test.sh`, keyed by the release it upgrades from.
- The seed needs Spaces and the unversioned API, so the previous release must be 26.11.0 or later.
