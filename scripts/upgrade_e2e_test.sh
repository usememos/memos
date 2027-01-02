#!/usr/bin/env bash

# End-to-end upgrade test through the REST API.
#
# Builds the previous stable release and the current worktree, fills an
# instance of the previous release with data, upgrades it with the current
# build, and checks that the data reads back the same and that the current
# build behaves as scripts/upgrade_e2e/checks.sh describes. See
# scripts/upgrade_e2e/README.md.

set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
E2E_DIR="$SCRIPT_DIR/upgrade_e2e"

previous_tag="${MEMOS_UPGRADE_PREVIOUS_TAG:-}"
keep_resources="${MEMOS_UPGRADE_KEEP_RESOURCES:-0}"
targets=()

usage() {
  cat <<'EOF'
Usage: ./scripts/upgrade_e2e_test.sh [options] [target...]

Seeds an instance of the previous stable release, upgrades it with the current
worktree and checks the result through the REST API.

Targets:
  sqlite     SQLite in a temporary directory (default)
  postgres   PostgreSQL 18 in Docker
  mysql      MySQL 8.4 in Docker
  mariadb    MariaDB 11.4.13 in Docker, through the MySQL driver
  all        every target above

Options:
  --previous-tag TAG   Release to upgrade from. By default, the newest stable
                       tag before HEAD. It must be 26.11.0 or later.
  --keep-resources     Keep the work directory and containers for debugging.
  -h, --help           Show this help text.

Environment equivalents:
  MEMOS_UPGRADE_PREVIOUS_TAG
  MEMOS_UPGRADE_KEEP_RESOURCES=1

Examples:
  ./scripts/upgrade_e2e_test.sh
  ./scripts/upgrade_e2e_test.sh all
  ./scripts/upgrade_e2e_test.sh --previous-tag 26.11.3 postgres
EOF
}

log() {
  printf '\n==> %s\n' "$*"
}

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

while (($# > 0)); do
  case "$1" in
    --previous-tag)
      (($# >= 2)) || die "--previous-tag requires a value"
      previous_tag="$2"
      shift 2
      ;;
    --keep-resources)
      keep_resources=1
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    sqlite | postgres | mysql | mariadb)
      targets+=("$1")
      shift
      ;;
    all)
      targets+=(sqlite postgres mysql mariadb)
      shift
      ;;
    *)
      usage >&2
      die "unknown option or target: $1"
      ;;
  esac
done
((${#targets[@]} > 0)) || targets=(sqlite)

needs_docker=0
for target in "${targets[@]}"; do
  [[ "$target" == sqlite ]] || needs_docker=1
done

for command_name in curl git go jq python3 sqlite3 unzip; do
  command -v "$command_name" >/dev/null 2>&1 || die "$command_name is required"
done
if ((needs_docker)); then
  command -v docker >/dev/null 2>&1 || die "docker is required for database targets"
  docker info >/dev/null 2>&1 || die "Docker is not running"
fi

if [[ -z "$previous_tag" ]]; then
  previous_tag="$(bash "$SCRIPT_DIR/release_version.sh" previous-tag "$REPO_ROOT")"
fi
git -C "$REPO_ROOT" rev-parse --verify --quiet "refs/tags/$previous_tag" >/dev/null || die "unknown tag: $previous_tag"

run_id="$(date +%s)-$$"
work_dir="$(mktemp -d)"
previous_source="$work_dir/previous-source"
server_pid=""
mock_pid=""
failed_targets=()

stop_server() {
  if [[ -n "$server_pid" ]]; then
    kill "$server_pid" >/dev/null 2>&1 || true
    wait "$server_pid" >/dev/null 2>&1 || true
    server_pid=""
  fi
}

cleanup() {
  local status=$?
  trap - EXIT
  stop_server
  [[ -z "$mock_pid" ]] || kill "$mock_pid" >/dev/null 2>&1 || true
  if [[ -d "$previous_source" ]]; then
    git -C "$REPO_ROOT" worktree remove --force "$previous_source" >/dev/null 2>&1 || true
  fi
  if [[ "$keep_resources" == "1" ]]; then
    printf '\nKept for debugging: %s\n' "$work_dir"
    ((needs_docker == 0)) || printf 'Containers are labelled org.usememos.upgrade-e2e=%s\n' "$run_id"
  else
    if ((needs_docker)); then
      local container_id
      for container_id in $(docker ps --all --quiet --filter "label=org.usememos.upgrade-e2e=$run_id"); do
        docker rm --force "$container_id" >/dev/null 2>&1 || true
      done
    fi
    rm -rf "$work_dir"
  fi
  exit "$status"
}
trap cleanup EXIT

free_port() {
  python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'
}

# start_server BINARY DATA_DIR LOG [DRIVER DSN] starts a server and waits for it.
start_server() {
  local binary="$1" data_dir="$2" log_file="$3"
  local args=(--port "$server_port" --data "$data_dir")
  (($# < 5)) || args+=(--driver "$4" --dsn "$5")
  "$binary" "${args[@]}" >"$log_file" 2>&1 &
  server_pid=$!
  local attempt
  for attempt in $(seq 1 120); do
    if curl --fail --silent --max-time 2 "$BASE/api/instance/profile" >/dev/null 2>&1; then
      return
    fi
    kill -0 "$server_pid" >/dev/null 2>&1 || break
    sleep 0.5
  done
  tail -20 "$log_file" >&2
  die "$(basename "$binary") did not become ready"
}

# The database a target runs on. start_database sets driver, dsn and fresh_dsn
# (a second, empty database in the same server); dump_schema prints a schema.
container=""
driver=""
dsn=""
fresh_dsn=""
database_password=""
database_client=""
database_dump=""

start_database() {
  local target="$1" port attempt
  database_password="$(openssl rand -hex 12)"
  container="memos-upgrade-e2e-$target-$run_id"
  local run=(docker run --detach --name "$container" --label "org.usememos.upgrade-e2e=$run_id")
  case "$target" in
    postgres)
      "${run[@]}" --env "POSTGRES_PASSWORD=$database_password" --env POSTGRES_DB=memos --publish 127.0.0.1::5432 postgres:18 >/dev/null
      port="$(docker port "$container" 5432/tcp | sed 's/.*://')"
      driver=postgres
      dsn="postgresql://postgres:$database_password@127.0.0.1:$port/memos?sslmode=disable"
      fresh_dsn="postgresql://postgres:$database_password@127.0.0.1:$port/fresh?sslmode=disable"
      database_shell() { docker exec "$container" psql --username postgres --dbname memos --tuples-only --command "$1"; }
      dump_schema() {
        docker exec "$container" pg_dump --username postgres --schema-only --no-owner --no-comments "$1" |
          grep --invert-match --extended-regexp '^(--|SET |SELECT pg_catalog|\\(un)?restrict|$)'
      }
      ;;
    mysql | mariadb)
      database_client=mysql
      database_dump=mysqldump
      if [[ "$target" == mariadb ]]; then
        database_client=mariadb
        database_dump=mariadb-dump
        "${run[@]}" --env "MARIADB_ROOT_PASSWORD=$database_password" --env MARIADB_DATABASE=memos --publish 127.0.0.1::3306 mariadb:11.4.13 >/dev/null
      else
        "${run[@]}" --env "MYSQL_ROOT_PASSWORD=$database_password" --env MYSQL_DATABASE=memos --publish 127.0.0.1::3306 mysql:8.4 >/dev/null
      fi
      port="$(docker port "$container" 3306/tcp | sed 's/.*://')"
      driver=mysql
      dsn="root:$database_password@tcp(127.0.0.1:$port)/memos"
      fresh_dsn="root:$database_password@tcp(127.0.0.1:$port)/fresh"
      # The password reaches the client through the environment, not the command line.
      database_shell() { docker exec --env "MYSQL_PWD=$database_password" "$container" "$database_client" --user root --host 127.0.0.1 --execute "$1" memos; }
      dump_schema() {
        docker exec --env "MYSQL_PWD=$database_password" "$container" "$database_dump" --user root --host 127.0.0.1 --no-data --skip-comments --compact "$1" |
          sed -E 's/ AUTO_INCREMENT=[0-9]+//'
      }
      ;;
  esac
  for attempt in $(seq 1 120); do
    if database_shell 'select 1' >/dev/null 2>&1; then
      # The server restarts once while it initializes; wait until it stays up.
      sleep 2
      database_shell 'select 1' >/dev/null 2>&1 && break
    fi
    sleep 1
  done
  database_shell 'select 1' >/dev/null 2>&1 || die "the $target database did not become ready"
  database_shell 'create database fresh' >/dev/null
}

sqlite_schema() {
  sqlite3 "$1" .schema | tr -s ' \n\t' ' ' | sed 's/; /;\n/g' | sed -E 's/^ +//; s/ +$//; s/["`]//g' | sort
}

# expected_changes prints a pattern of snapshot lines that may differ after an
# upgrade from the previous release, or nothing.
expected_changes() {
  case "$previous_tag" in
    # 26.12 corrected memo snippets, and reports an unset language as empty instead of "en".
    26.11.*) printf '%s' '"snippet":|"locale": "(en)?"' ;;
    *) ;;
  esac
}

run_target() {
  local target="$1"
  export TARGET="$target"
  export WORK="$work_dir/$target"
  export DATA_DIR="$WORK/data"
  mkdir -p "$DATA_DIR"
  server_port="$(free_port)"
  export BASE="http://127.0.0.1:$server_port"
  local database=()
  local failed=0

  if [[ "$target" != sqlite ]]; then
    log "$target: starting the database"
    start_database "$target"
    database=("$driver" "$dsn")
  fi

  log "$target: seeding $previous_tag"
  start_server "$work_dir/memos-previous" "$DATA_DIR" "$WORK/previous.log" "${database[@]+"${database[@]}"}"
  bash "$E2E_DIR/seed.sh"
  bash "$E2E_DIR/snapshot.sh" "$WORK/before"
  stop_server

  log "$target: upgrading to $CURRENT_VERSION"
  start_server "$work_dir/memos-current" "$DATA_DIR" "$WORK/current.log" "${database[@]+"${database[@]}"}"
  grep --extended-regexp 'start migration|applying migration|migration completed' "$WORK/current.log" |
    sed -E 's/^time=[^ ]+ level=[A-Z]+ //' || true
  bash "$E2E_DIR/snapshot.sh" "$WORK/after"

  local changes unexpected pattern
  changes="$(diff --recursive "$WORK/before" "$WORK/after" | grep '^[<>]' || true)"
  pattern="$(expected_changes)"
  unexpected="$changes"
  [[ -z "$pattern" ]] || unexpected="$(grep --invert-match --extended-regexp "$pattern" <<<"$changes" || true)"
  if [[ -n "$unexpected" ]]; then
    printf 'FAIL  data read through the API changed across the upgrade:\n%s\n' "$unexpected"
    failed=1
  else
    printf 'ok    data read through the API is the same after the upgrade\n'
  fi

  bash "$E2E_DIR/checks.sh" || failed=1
  stop_server

  log "$target: comparing the upgraded schema with a fresh install"
  local fresh_data="$WORK/fresh-data"
  mkdir -p "$fresh_data"
  if [[ "$target" == sqlite ]]; then
    start_server "$work_dir/memos-current" "$fresh_data" "$WORK/fresh.log"
    stop_server
    sqlite_schema "$DATA_DIR/memos_prod.db" >"$WORK/schema-upgraded.sql"
    sqlite_schema "$fresh_data/memos_prod.db" >"$WORK/schema-fresh.sql"
  else
    start_server "$work_dir/memos-current" "$fresh_data" "$WORK/fresh.log" "$driver" "$fresh_dsn"
    stop_server
    dump_schema memos >"$WORK/schema-upgraded.sql"
    dump_schema fresh >"$WORK/schema-fresh.sql"
  fi
  if diff "$WORK/schema-fresh.sql" "$WORK/schema-upgraded.sql" >"$WORK/schema.diff"; then
    printf 'ok    the upgraded schema matches a fresh install\n'
  else
    printf 'FAIL  the upgraded schema differs from a fresh install:\n'
    cat "$WORK/schema.diff"
    failed=1
  fi

  if [[ "$target" == sqlite ]]; then
    log "$target: starting $previous_tag on the upgraded data"
    "$work_dir/memos-previous" --port "$server_port" --data "$DATA_DIR" >"$WORK/downgrade.log" 2>&1 &
    server_pid=$!
    sleep 3
    if kill -0 "$server_pid" >/dev/null 2>&1; then
      printf 'FAIL  the previous release started on a newer database\n'
      failed=1
    elif grep --quiet 'cannot downgrade' "$WORK/downgrade.log"; then
      printf 'ok    the previous release refuses the newer database\n'
    else
      printf 'FAIL  the previous release stopped without naming the downgrade:\n'
      tail -5 "$WORK/downgrade.log"
      failed=1
    fi
    stop_server
  fi

  if [[ -n "$container" && "$keep_resources" != "1" ]]; then
    docker rm --force "$container" >/dev/null 2>&1 || true
  fi
  container=""
  ((failed == 0)) || failed_targets+=("$target")
}

log "Building the current worktree"
(cd "$REPO_ROOT" && go build -o "$work_dir/memos-current" ./cmd/memos)
CURRENT_VERSION="$("$work_dir/memos-current" --version)"
export CURRENT_VERSION

log "Building $previous_tag"
git -C "$REPO_ROOT" worktree add --detach "$previous_source" "$previous_tag" >/dev/null 2>&1
(cd "$previous_source" && go build -ldflags "-X github.com/usememos/memos/internal/version.Version=$previous_tag" -o "$work_dir/memos-previous" ./cmd/memos)
git -C "$REPO_ROOT" worktree remove --force "$previous_source"

log "Starting the mock AI provider"
mock_port="$(free_port)"
export MOCK_AI="127.0.0.1:$mock_port"
export MOCK_AI_LOG="$work_dir/mock-ai.log"
: >"$MOCK_AI_LOG"
python3 "$E2E_DIR/mock_ai.py" "$mock_port" "$MOCK_AI_LOG" &
mock_pid=$!
disown "$mock_pid"

PASSWORD="$(openssl rand -hex 9)Aa1"
export PASSWORD
export PREVIOUS_TAG="$previous_tag"

for target in "${targets[@]}"; do
  run_target "$target"
done

if ((${#failed_targets[@]} > 0)); then
  log "Upgrade end-to-end test failed on: ${failed_targets[*]}"
  exit 1
fi
log "Upgrade end-to-end test passed: $previous_tag to $CURRENT_VERSION on ${targets[*]}"
