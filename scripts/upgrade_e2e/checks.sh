#!/usr/bin/env bash

# Checks the current build against an instance that was seeded on the previous
# release and then upgraded. They cover what only shows end to end: state that
# crosses the upgrade, the REST gateway, each database's SQL, files on disk and
# calls to an AI provider. Rules of a single handler belong in the Go tests.
#
# These checks describe how the current build behaves. When a change alters
# that on purpose, change the check with it.

set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/upgrade_e2e/lib.sh
source "$SCRIPT_DIR/lib.sh"
# shellcheck disable=SC1091
source "$WORK/state.env"

admin="$TOKEN_admin" alice="$TOKEN_alice" bob="$TOKEN_bob" carol="$TOKEN_carol"

# update MEMO TOKEN MASK JSON patches a memo; the name is added to the body.
update() {
  call PATCH "/api/$1?updateMask=$3" "$2" "$(jq -c --arg name "$1" '. + {name: $name}' <<<"$4")"
}

# list_memos TOKEN FILTER lists memos that pass a filter.
list_memos() {
  call GET "/api/memos?pageSize=200&filter=$(urlencode "$2")" "$1"
}

# search TOKEN QUERY [EXTRA] runs a semantic search.
search() {
  call GET "/api/memos:semanticSearch?query=$(urlencode "$2")${3:-}" "$1"
}

# count FILTER counts the memos of the last response that match a jq condition.
count() {
  field "[.memos[]? | select($1)] | length"
}

password_sign_in() {
  call POST /api/auth/signin "" "$(jq -nc --arg username "$1" --arg password "$2" \
    '{passwordCredentials: {username: $username, password: $password}}')"
}

section "State carried over the upgrade"
call GET /api/instance/profile
expect_eq "the instance reports the current version" "$(field .version)" "$CURRENT_VERSION"
call GET /api/auth/me "$admin"
expect_code "the admin's access token still works" 200
call GET /api/auth/me "$carol"
expect_code "a user's access token still works" 200
call GET "/api/$MEMO_BACKDATED" "$admin"
expect_eq "a backdated memo keeps its creation time" "$(field .createTime)" "2020-02-29T12:00:00Z"
call GET /api/users/alice/settings/GENERAL "$alice"
expect_eq "a saved language survives" "$(field .generalSetting.locale)" fr

section "Password sign-in policy, turned on before the upgrade"
password_sign_in admin "$PASSWORD"
expect_code "admin password sign-in is refused" 403
password_sign_in alice "$PASSWORD"
expect_code "user password sign-in is refused" 403
call POST /api/users "$admin" "$(jq -nc --arg password "$PASSWORD" '{username: "dave", password: $password, role: "USER"}')"
expect_code "creating a user with a password is refused" 403
call PATCH '/api/users/alice?updateMask=password' "$alice" "$(jq -nc --arg password "${PASSWORD}x" '{name: "users/alice", password: $password}')"
expect_code "changing a password is refused" 403
call PATCH '/api/users/alice?updateMask=display_name' "$alice" '{"name": "users/alice", "displayName": "Alice A."}'
expect_code "other profile changes still work" 200

section "Instance settings change only the fields a request names"
call PATCH /api/instance/settings/GENERAL "$admin" '{"generalSetting": {"disallowPasswordAuth": false}}'
expect_code "the admin turns the policy off with an access token" 200
expect_eq "  the custom profile is kept" "$(field .generalSetting.customProfile.title)" "Upgrade Lab"
call PATCH '/api/instance/settings/GENERAL?updateMask=general_setting.week_start_day_offset' "$admin" \
  '{"generalSetting": {"weekStartDayOffset": 1, "disallowPasswordAuth": true}}'
expect_code "an explicit mask is accepted" 200
expect_eq "  the named field changes" "$(field .generalSetting.weekStartDayOffset)" 1
expect_eq "  a field outside the mask does not" "$(field .generalSetting.disallowPasswordAuth)" false
call PATCH '/api/instance/settings/GENERAL?updateMask=general_setting.bogus' "$admin" '{"generalSetting": {}}'
expect_code "an unknown path is refused" 400
password_sign_in admin "$PASSWORD"
expect_code "admin password sign-in works again" 200
password_sign_in admin "wrong-$PASSWORD"
expect_code "a wrong password is refused" 400

section "Memo size limit through the REST gateway"
call POST /api/memos "$admin" "$(jq -nc '{content: ("a" * 9000), visibility: "PRIVATE"}')"
expect_code "a memo over 8 KiB returns 413" 413
expect_has "  the refusal names the metric" "$BODY" MEMO_CONTENT_BYTES
update "$MEMO_TASKS" "$admin" content "$(jq -nc '{content: ("a" * 9000)}')"
expect_code "an update over 8 KiB returns 413" 413
call POST /api/memos "$admin" "$(jq -nc '{content: ("b" * 8000), visibility: "PRIVATE"}')"
expect_code "a memo under the limit is accepted" 200
call DELETE "/api/$(field .name)" "$admin"

section "Space admins manage shared memos (alice is a Team admin, bob a member, carol an outsider)"
if [[ "$PREVIOUS_TAG" == 26.11.* ]]; then
  expect_eq "26.11 refused a Space admin's edit" "$PREVIOUS_SPACE_ADMIN_EDIT_CODE" 403
fi
call GET "/api/$TEAM_BOB_PRIVATE" "$alice"
expect_code "a Space admin cannot read a member's private memo" 403 404
update "$TEAM_BOB_PRIVATE" "$alice" visibility '{"visibility": "SPACE"}'
expect_code "nor change it" 403 404
update "$TEAM_BOB_SPACE" "$alice" visibility '{"visibility": "PROTECTED"}'
expect_code "a Space admin changes a member's memo visibility" 200
update "$TEAM_BOB_SPACE" "$alice" visibility '{"visibility": "SPACE"}'
expect_code "and changes it back" 200
update "$TEAM_BOB_SPACE" "$alice" pinned '{"pinned": true}'
expect_code "a Space admin pins a member's memo" 200
update "$TEAM_BOB_ARCHIVE" "$alice" state '{"state": "ARCHIVED"}'
expect_code "a Space admin archives a member's memo" 200
expect_eq "  the answer carries only the memo name" "$(field '.content // ""')" ""
call GET "/api/$TEAM_BOB_ARCHIVE" "$bob"
expect_eq "  the author sees it archived" "$(field .state)" ARCHIVED
update "$TEAM_BOB_PROTECTED" "$alice" visibility '{"visibility": "PRIVATE"}'
expect_code "a Space admin makes a member's memo private" 200
call GET "/api/$TEAM_BOB_PROTECTED" "$alice"
expect_code "  and can no longer read it" 403 404
update "$TEAM_BOB_MOVE" "$alice" space "$(jq -nc --arg space "$SPACE_ALPHA" '{space: $space}')"
expect_code "a move must restate the SPACE visibility" 400
update "$TEAM_BOB_MOVE" "$alice" space,visibility "$(jq -nc --arg space "$SPACE_ALPHA" '{space: $space, visibility: "SPACE"}')"
expect_code "a Space admin moves a member's memo to another of her Spaces" 200
call DELETE "/api/$TEAM_BOB_MOVE" "$bob"
expect_code "  the author, who is not in that Space, can still delete it" 200
call POST "/api/$TEAM_BOB_PUBLIC/shares" "$alice" '{}'
expect_code "a Space admin creates a share link on a member's memo" 200
call DELETE "/api/$(field .name)" "$alice"
expect_code "  and deletes it" 200
call DELETE "/api/$TEAM_BOB_COMMENT" "$alice"
expect_code "a Space admin deletes a member's comment" 200
call DELETE "/api/$TEAM_BOB_DELETE" "$alice"
expect_code "a Space admin deletes a member's memo" 200
call POST /api/memos "$alice" "$(jq -nc --arg space "$SPACE_TEAM" '{content: "Alice team note", visibility: "SPACE", space: $space}')"
alice_team_memo="$(field .name)"
update "$alice_team_memo" "$bob" state '{"state": "ARCHIVED"}'
expect_code "a plain member cannot archive another member's memo" 403
call DELETE "/api/$TEAM_BOB_PUBLIC" "$carol"
expect_code "an outsider cannot delete a public Space memo" 403
update "$MEMO_RECIPE" "$alice" state '{"state": "ARCHIVED"}'
expect_code "a Space admin has no say over memos outside a Space" 403

section "AI provider endpoints"
if [[ "$PREVIOUS_TAG" == 26.11.* ]]; then
  expect_eq "26.11 called an OPENAI endpoint without a path at its root" \
    "$(jq --raw-output 'select(.path == "/models") | .path' "$MOCK_AI_LOG" | head -1)" /models
fi
requests_before="$(wc -l <"$MOCK_AI_LOG")"
call POST /api/ai:suggestTags "$admin" '{"content": "pasta for dinner"}'
expect_code "tag suggestions answer from the stored provider" 200
sleep 0.3
expect_has "  the stored endpoint without a path is called under /v1" \
  "$(tail -n "+$((requests_before + 1))" "$MOCK_AI_LOG" | jq --raw-output .path | sort -u | tr '\n' ' ')" /v1/chat/completions

call GET /api/instance/settings/AI "$admin"
ai_setting="$(jq -c .aiSetting <<<"$BODY")"
# save_ai JQ saves the AI setting after applying a jq program to the stored one.
save_ai() {
  local program='{name: "instance/settings/AI", aiSetting: ('"$1"')}'
  call PATCH /api/instance/settings/AI "$admin" "$(jq -c --arg mock "http://$MOCK_AI" "$program" <<<"$ai_setting")"
}
save_ai '.providers += [{id: "q", title: "Q", type: "OPENAI_COMPATIBLE", endpoint: ($mock + "/v1?x=1"), apiKey: "k-123456789012"}]'
expect_code "an endpoint with a query is refused" 400
save_ai '.providers += [{id: "f", title: "F", type: "OPENAI_COMPATIBLE", endpoint: ($mock + "/v1#frag"), apiKey: "k-123456789012"}]'
expect_code "an endpoint with a fragment is refused" 400
save_ai '.providers += [
  {id: "root", title: "Root", type: "OPENAI", endpoint: $mock, apiKey: "k-123456789012"},
  {id: "short", title: "Short", type: "OPENAI_COMPATIBLE", endpoint: ($mock + "/v1"), apiKey: "abcd"},
  {id: "anthropic", title: "Anthropic", type: "ANTHROPIC_COMPATIBLE", endpoint: ($mock + "/v1"), apiKey: "k-123456789012"}
]'
expect_code "new providers are saved" 200
expect_eq "  an OPENAI endpoint without a path is saved with /v1" \
  "$(field '.aiSetting.providers[] | select(.id == "root") | .endpoint')" "http://$MOCK_AI/v1"
expect_eq "  an ANTHROPIC_COMPATIBLE endpoint drops its trailing /v1" \
  "$(field '.aiSetting.providers[] | select(.id == "anthropic") | .endpoint')" "http://$MOCK_AI"
expect_eq "  a short API key is fully masked" \
  "$(field '.aiSetting.providers[] | select(.id == "short") | .apiKeyHint | test("[abcd]")')" false
expect_eq "  no API key is returned" "$(field '[.aiSetting.providers[] | select((.apiKey // "") != "")] | length')" 0

section "AI search by meaning"
search "$admin" dinner
expect_code "search is refused while no embedding model is set" 400
call PATCH /api/instance/settings/AI "$admin" '{"aiSetting": {"embedding": {"providerId": "compat", "model": "mock-embed"}}}'
expect_code "the admin turns AI search on, naming only that field" 200
call GET /api/instance/profile "$admin"
expect_eq "  the profile offers it to signed-in users" "$(field .aiFeatures.semanticSearch)" true
call GET /api/instance/profile
expect_eq "  and says nothing about AI to visitors" "$(field '.aiFeatures // "hidden"')" hidden
for _ in $(seq 1 40); do
  call GET /api/ai/embeddingIndexStatus "$admin"
  [[ "$(field .memoCount)" != "0" && "$(field .memoCount)" == "$(field .indexedCount)" ]] && break
  sleep 0.5
done
expect_eq "every memo from before the upgrade is indexed" "$(field .indexedCount)" "$(field .memoCount)"
call GET /api/ai/embeddingIndexStatus "$alice"
expect_code "the index status is for admins" 403
search "$admin" "what should I eat tonight"
expect_code "a question is answered" 200
expect_has "  with the recipe among the two closest memos" "$(field '[.memos[0:2][].name] | join(" ")')" "$MEMO_RECIPE"
expect_eq "  none of which shares a word with the question" "$(count '.content | test("eat|tonight|should")')" 0
expect_eq "  and without unrelated memos" "$(count '.content | test("Tokyo|Oslo|novel")')" 0
search "$admin" "jog exercise"
expect_eq "an owner finds a private memo" "$(field '.memos[0].name')" "$MEMO_RUN"
search "$carol" "jog exercise"
expect_eq "  another user does not" "$(count ".name == \"$MEMO_RUN\"")" 0
search "$alice" "server crash debug"
expect_eq "a Space member finds a Space memo" "$(count ".name == \"$TEAM_BOB_SPACE\"")" 1
search "$carol" "server crash debug"
expect_eq "  an outsider does not" "$(count ".name == \"$TEAM_BOB_SPACE\"")" 0
search "$admin" food "&filter=$(urlencode 'visibility == "PUBLIC"')"
expect_eq "a filter narrows the results" "$(count '.visibility != "PUBLIC"')" 0
search "$admin" food '&pageSize=1'
expect_eq "the page size is honoured" "$(field '.memos | length')" 1
search "" dinner
expect_code "a visitor's search is refused" 401
call POST /api/memos "$admin" '{"content": "Marathon training plan for the gym", "visibility": "PRIVATE"}'
new_memo="$(field .name)"
for _ in $(seq 1 20); do
  search "$admin" "workout fitness"
  [[ "$(count ".name == \"$new_memo\"")" == "1" ]] && break
  sleep 0.5
done
expect_eq "a new memo is found within seconds" "$(count ".name == \"$new_memo\"")" 1
update "$new_memo" "$admin" content '{"content": "Library book about an author"}'
for _ in $(seq 1 20); do
  search "$admin" "novel chapter"
  [[ "$(count ".name == \"$new_memo\"")" == "1" ]] && break
  sleep 0.5
done
expect_eq "an edited memo is indexed again" "$(count ".name == \"$new_memo\"")" 1
call DELETE "/api/$new_memo" "$admin"
call PATCH /api/instance/settings/AI "$admin" '{"aiSetting": {"embedding": null}}'
expect_code "the admin turns AI search off by clearing that field" 200
search "$admin" dinner
expect_code "  and search is refused again" 400
call PATCH /api/instance/settings/AI "$admin" '{"aiSetting": {"embedding": {"providerId": "compat", "model": "mock-embed"}}}'
expect_code "the admin turns it back on" 200

section "Space filters and the user's Space order"
list_memos "$alice" "space == \"$SPACE_TEAM\""
expect_code "space == is accepted" 200
expect_eq "  and returns only Team memos" "$(count ".space != \"$SPACE_TEAM\"")" 0
list_memos "$alice" "space != \"$SPACE_TEAM\""
expect_code "space != is accepted" 200
expect_eq "  and returns no Team memo" "$(count ".space == \"$SPACE_TEAM\"")" 0
expect_eq "  but keeps memos outside every Space" "$(field '[.memos[] | select(.space == null)] | length > 0')" true
list_memos "$alice" "space in [\"$SPACE_TEAM\", \"$SPACE_ALPHA\"]"
expect_code "space in [...] is accepted" 200
expect_eq "  and returns memos of both Spaces" "$(field '[.memos[].space] | unique | length')" 2
list_memos "$alice" 'space == null'
expect_eq "space == null returns only memos outside a Space" "$(count '.space != null')" 0
list_memos "$alice" 'space != null'
expect_eq "space != null returns only memos in a Space" "$(count '.space == null')" 0
list_memos "$admin" 'parent == null'
expect_eq "parent == null leaves comments out" "$(count '.parent != null')" 0
list_memos "$carol" "space != \"$SPACE_TEAM\""
expect_code "a filter naming a Space the caller is not in is refused as not found" 404
list_memos "$admin" 'tags.size() > 1'
expect_code "the method form of size() is accepted" 200
call POST '/api/users/alice/spaces:reorder' "$alice" "$(jq -nc --arg a "$SPACE_BETA" --arg b "$SPACE_TEAM" --arg c "$SPACE_ALPHA" '{names: [$a, $b, $c]}')"
expect_code "a user reorders her Spaces" 200
call GET '/api/spaces?pageSize=200' "$alice"
expect_eq "  and the list follows that order" "$(field '[.spaces[].title] | join(",")')" "Beta,Team,Alpha"
call POST '/api/users/alice/spaces:reorder' "$bob" "$(jq -nc --arg a "$SPACE_TEAM" '{names: [$a]}')"
expect_code "nobody reorders another user's Spaces" 403

section "Creating memos"
call POST /api/memos "$admin" '{"content": "Authored earlier", "visibility": "PRIVATE", "createTime": "2021-06-01T08:00:00Z", "pinned": true}'
expect_eq "a memo takes the creation time it is given" "$(field .createTime)" "2021-06-01T08:00:00Z"
expect_eq "  and is pinned when asked" "$(field .pinned)" true
dated_memo="$(field .name)"
update "$dated_memo" "$admin" create_time '{"createTime": "2019-01-02T03:04:05Z"}'
expect_eq "its author changes the creation time later" "$(field .createTime)" "2019-01-02T03:04:05Z"
call DELETE "/api/$dated_memo" "$admin"

section "Files, export and import"
headers="$(curl --silent --dump-header - --output /dev/null --header "Authorization: Bearer $alice" \
  "$BASE/file/attachments/${ATTACHMENT_ALICE#attachments/}/x.txt" | tr 'A-Z' 'a-z')"
expect_has "a download keeps a Unicode filename" "$headers" "filename*=utf-8''%d0%b7"
expect_eq "a thumbnail of a transparent PNG stays a PNG" \
  "$(curl --silent --output /dev/null --write-out '%{http_code} %{content_type}' --header "Authorization: Bearer $admin" \
    "$BASE/file/attachments/${ATTACHMENT_ADMIN#attachments/}/pixel.png?thumbnail=true")" "200 image/png"
call DELETE "/api/$ATTACHMENT_BOB" "$carol"
expect_code "a stranger cannot delete an attachment" 403
call DELETE "/api/$ATTACHMENT_BOB" "$admin"
expect_code "the instance admin can" 200

# export_admin FILE downloads the admin's archive and prints the status code.
export_admin() {
  curl --silent --output "$1" --write-out '%{http_code}' --header "Authorization: Bearer $admin" "$BASE/file/users/admin/export"
}
# import_into_carol FILE [VALIDATE_ONLY] sends an archive in one request.
import_into_carol() {
  call POST '/api/users/carol:importMemos' "$carol" "$(jq -nc --rawfile data <(base64 <"$1" | tr -d '\n') \
    --argjson size "$(wc -c <"$1" | tr -d ' ')" --argjson validate "${2:-false}" \
    '{spec: {totalSize: $size}, writeOffset: 0, data: $data, finishWrite: true, validateOnly: $validate}')"
}
carols_memos() {
  list_memos "$carol" 'creator == "users/carol"'
}

expect_eq "the admin exports memos as an archive" "$(export_admin "$WORK/export.zip")" 200
expect_has "  which is a ZIP holding memo records" "$(unzip -l "$WORK/export.zip" 2>&1)" memos/
expect_eq "a user cannot export" \
  "$(curl --silent --output /dev/null --write-out '%{http_code}' --header "Authorization: Bearer $alice" "$BASE/file/users/alice/export")" 403
import_into_carol "$WORK/export.zip" true
expect_code "another user checks the archive before importing" 200
expect_eq "  and it has no warnings" "$(field '.plan.warnings // [] | length')" 0
import_into_carol "$WORK/export.zip"
expect_code "the import runs" 200
expect_eq "  without failures" "$(field '.report.failed // 0')" 0
carols_memos
imported="$(field '.memos | length')"
expect_eq "  and the memos are now hers" "$((imported > 0))" 1
expect_eq "  with their creation time" "$(field '[.memos[] | select(.content | test("Backdated")) | .createTime] | first')" "2020-02-29T12:00:00Z"
expect_eq "  and their place" "$(field '[.memos[] | select(.content | test("Oslo")) | .location.placeholder] | first')" Oslo
import_into_carol "$WORK/export.zip"
expect_code "importing the same archive again runs" 200
carols_memos
expect_eq "  and adds nothing" "$(field '.memos | length')" "$imported"

# An attachment whose file is gone is left out of the export, and the reader says so.
call POST /api/attachments "$admin" "$(jq -nc --arg content "$(printf 'lost bytes' | base64)" \
  '{filename: "lostfile.txt", type: "text/plain", content: $content}')"
lost_attachment="$(field .name)"
call POST /api/memos "$admin" "$(jq -nc --arg name "$lost_attachment" '{content: "Memo with a lost file", visibility: "PRIVATE", attachments: [{name: $name}]}')"
lost_file="$(find "$DATA_DIR/assets" -name '*_lostfile.txt' | head -1)"
if [[ -n "$lost_file" ]]; then
  rm "$lost_file"
  expect_eq "an export still succeeds when one attachment file is gone" "$(export_admin "$WORK/export-gap.zip")" 200
  archive_listing="$(unzip -l "$WORK/export-gap.zip" 2>&1)"
  expect_eq "  the lost file is left out" "$(grep -c lostfile.txt <<<"$archive_listing" || true)" 0
  expect_has "  the other attachment is there" "$archive_listing" pixel
  import_into_carol "$WORK/export-gap.zip" true
  expect_has "  and a reader is warned about the gap" "$(field '.plan.warnings | tostring')" "attachments but the archive holds"
else
  fail "an export still succeeds when one attachment file is gone" "the uploaded file was not found under $DATA_DIR/assets"
fi

section "Other surfaces"
call GET "/api/memos/-/linkMetadata?url=$(urlencode "http://$MOCK_AI/v1/models")" "$admin"
expect_code "a link preview refuses a loopback address" 400 403
expect_has "the web app is served for a dotted username" \
  "$(curl --silent --output /dev/null --write-out '%{http_code} %{content_type}' "$BASE/u/first.last")" "200 text/html"
# mcp TOKEN ORIGIN JSON sends one MCP request and sets CODE and BODY.
mcp() {
  local args=(--silent --output "$WORK/response" --write-out '%{http_code}' --request POST "$BASE/mcp"
    --header 'Content-Type: application/json' --header 'Accept: application/json, text/event-stream' --data "$3")
  [[ -z "$1" ]] || args+=(--header "Authorization: Bearer $1")
  [[ -z "$2" ]] || args+=(--header "Origin: $2")
  CODE="$(curl "${args[@]}")"
  BODY="$(cat "$WORK/response")"
}
initialize='{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "e2e", "version": "0"}}}'
mcp "$admin" "" "$initialize"
expect_code "MCP accepts an access token" 200
mcp "$admin" https://evil.example "$initialize"
expect_code "MCP refuses a foreign origin" 403
mcp "" "" '{"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "memo_list_memos", "arguments": {}}}'
expect_has "MCP refuses a visitor's tool call" "$BODY" "401 Unauthorized"
mcp "$admin" "" '{"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "memo_semantic_search_memos", "arguments": {"query": "what should I eat tonight"}}}'
expect_has "the MCP search tool finds the recipe" "$BODY" pasta

finish "$TARGET"
