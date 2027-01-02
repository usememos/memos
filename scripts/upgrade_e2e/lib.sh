# Helpers shared by seed.sh, snapshot.sh and checks.sh. Source it; do not run it.
#
# The caller exports:
#   BASE      URL of the instance under test, such as http://127.0.0.1:8191
#   WORK      scratch directory of this run
#   PASSWORD  password of the four seeded users

PASS=0
FAIL=0
FAILED_CHECKS=()

# call METHOD PATH [TOKEN] [JSON] sends a request and sets CODE and BODY.
call() {
  local method="$1" route="$2" token="${3:-}" data="${4:-}"
  local args=(--silent --output "$WORK/response" --write-out '%{http_code}' --request "$method" "$BASE$route")
  [[ -z "$token" ]] || args+=(--header "Authorization: Bearer $token")
  [[ -z "$data" ]] || args+=(--header 'Content-Type: application/json' --data-binary "$data")
  : >"$WORK/response"
  CODE="$(curl "${args[@]}" || true)"
  BODY="$(cat "$WORK/response")"
}

# field FILTER prints a jq result from the last response body.
field() {
  jq --raw-output "$1" <<<"$BODY" 2>/dev/null || true
}

# urlencode STRING prints STRING for use in a query.
urlencode() {
  jq --raw-output --null-input --arg value "$1" '$value | @uri'
}

section() {
  printf '\n## %s\n' "$1"
}

note() {
  printf 'note  %s\n' "$1"
}

pass() {
  PASS=$((PASS + 1))
  printf 'ok    %s\n' "$1"
}

fail() {
  FAIL=$((FAIL + 1))
  FAILED_CHECKS+=("$1")
  printf 'FAIL  %s: %s\n' "$1" "$2"
}

# expect_code NAME WANT... passes when the last response has one of the codes.
expect_code() {
  local name="$1" want
  shift
  for want in "$@"; do
    if [[ "$CODE" == "$want" ]]; then
      pass "$name [$CODE]"
      return
    fi
  done
  fail "$name" "want $* got $CODE: ${BODY:0:300}"
}

# expect_eq NAME GOT WANT
expect_eq() {
  if [[ "$2" == "$3" ]]; then
    pass "$1"
  else
    fail "$1" "want '$3' got '${2:0:300}'"
  fi
}

# expect_has NAME HAYSTACK NEEDLE
expect_has() {
  if [[ "$2" == *"$3"* ]]; then
    pass "$1"
  else
    fail "$1" "'$3' is not in: ${2:0:300}"
  fi
}

# finish NAME prints the totals and returns 1 when a check failed.
finish() {
  printf '\n== %s: %d passed, %d failed\n' "$1" "$PASS" "$FAIL"
  local name
  for name in "${FAILED_CHECKS[@]+"${FAILED_CHECKS[@]}"}"; do
    printf '   - %s\n' "$name"
  done
  ((FAIL == 0))
}

# sign_in USERNAME prints an access token.
sign_in() {
  local payload
  payload="$(jq --null-input --compact-output --arg username "$1" --arg password "$PASSWORD" \
    '{passwordCredentials: {username: $username, password: $password}}')"
  curl --silent --header 'Content-Type: application/json' --data "$payload" "$BASE/api/auth/signin" |
    jq --raw-output '.accessToken // empty'
}

# remember NAME VALUE keeps a value for later scripts in the state file.
remember() {
  printf '%s=%q\n' "$1" "$2" >>"$WORK/state.env"
  printf -v "$1" '%s' "$2"
}
