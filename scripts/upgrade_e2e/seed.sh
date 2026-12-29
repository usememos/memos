#!/usr/bin/env bash

# Fills a fresh instance of the previous release with data of every kind the
# API can read back: four users, memos, comments, reactions, relations,
# attachments, a share link, three Spaces, a saved view, a webhook, user and
# instance settings, AI providers and an identity provider. Names and tokens
# that later scripts need go to $WORK/state.env.
#
# It only uses requests the previous release accepts, so it must keep working
# against the oldest release this test is run from.

set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/upgrade_e2e/lib.sh
source "$SCRIPT_DIR/lib.sh"
: >"$WORK/state.env"

must() {
  if [[ "$CODE" != "200" ]]; then
    printf 'seed failed at %s: %s %s\n' "$1" "$CODE" "$BODY" >&2
    exit 1
  fi
}

# --- users, and a personal access token each (they outlive the password policy)
call POST /api/users "" "$(jq -nc --arg password "$PASSWORD" \
  '{username: "admin", password: $password, email: "admin@example.test", displayName: "Ada Admin"}')"
must "create admin"
admin_session="$(sign_in admin)"
for username in alice bob carol; do
  call POST /api/users "$admin_session" "$(jq -nc --arg username "$username" --arg password "$PASSWORD" \
    '{username: $username, password: $password, email: ($username + "@example.test"), displayName: $username, role: "USER"}')"
  must "create $username"
done
for username in admin alice bob carol; do
  call POST "/api/users/$username/personalAccessTokens" "$(sign_in "$username")" '{"description": "e2e", "expiresInDays": 0}'
  must "token of $username"
  remember "TOKEN_$username" "$(field .token)"
done
admin="$TOKEN_admin" alice="$TOKEN_alice" bob="$TOKEN_bob" carol="$TOKEN_carol"

# What the previous release answers here is compared with the current build.
call POST /api/users/carol/personalAccessTokens "$carol" '{"description": "negative", "expiresInDays": -5}'
remember PREVIOUS_NEGATIVE_EXPIRY_CODE "$CODE"

# --- memos
# memo TOKEN VARIABLE JSON creates a memo and remembers its name.
memo() {
  call POST /api/memos "$1" "$3"
  must "memo $2"
  remember "$2" "$(field .name)"
}
memo "$admin" MEMO_TASKS '{"content": "# Weekly plan\n\n- [ ] write the release notes\n- [x] tag the build\n\n#work #planning", "visibility": "PRIVATE"}'
memo "$admin" MEMO_RECIPE '{"content": "Garlic and tomato pasta recipe for dinner. Cook the pasta, then the soup. #cooking", "visibility": "PUBLIC"}'
memo "$admin" MEMO_TRAVEL '{"content": "Flight to Tokyo lands 07:40, hotel near the train station. #travel", "visibility": "PROTECTED"}'
memo "$admin" MEMO_CODE '{"content": "Code sample:\n\n```go\nfmt.Println(\"hi\")\n```\n\nSee https://example.com/docs and <mark>this highlight</mark>.", "visibility": "PRIVATE"}'
memo "$admin" MEMO_LINK_LIST '{"content": "Links list:\n\n- [x](https://example.com/x) is a link named x\n- [ ] a real open task", "visibility": "PRIVATE"}'
memo "$admin" MEMO_LINE_BREAKS '{"content": "line one<br>line two<br>line three #br", "visibility": "PRIVATE"}'
memo "$admin" MEMO_DEPLOY '{"content": "Note about the database migration and the deploy. #work", "visibility": "PRIVATE"}'
memo "$admin" MEMO_ARCHIVED '{"content": "Old note to archive. #archive", "visibility": "PRIVATE"}'
call PATCH "/api/$MEMO_ARCHIVED?updateMask=state" "$admin" "$(jq -nc --arg name "$MEMO_ARCHIVED" '{name: $name, state: "ARCHIVED"}')"
must "archive"
memo "$admin" MEMO_RUN '{"content": "Morning run in Oslo, 8 km. #fitness", "visibility": "PRIVATE", "location": {"placeholder": "Oslo", "latitude": 59.9139, "longitude": 10.7522}}'
memo "$admin" MEMO_BACKDATED '{"content": "Backdated memo from 2020. #history", "visibility": "PRIVATE", "createTime": "2020-02-29T12:00:00Z"}'
memo "$admin" MEMO_BOOK '{"content": "Reading a novel: chapter three. #books", "visibility": "PUBLIC"}'

# --- comments, reactions, a relation
memo "$alice" COMMENT_ALICE "$(jq -nc --arg parent "$MEMO_RECIPE" '{content: "Nice recipe @admin, saving it.", visibility: "PUBLIC", parent: $parent}')"
memo "$admin" COMMENT_NESTED "$(jq -nc --arg parent "$COMMENT_ALICE" '{content: "Thanks @alice!", visibility: "PUBLIC", parent: $parent}')"
memo "$bob" COMMENT_BOB "$(jq -nc --arg parent "$MEMO_RECIPE" '{content: "Bob agrees.", visibility: "PUBLIC", parent: $parent}')"
call POST "/api/$MEMO_RECIPE/reactions" "$alice" '{"reaction": {"reactionType": "👍"}}'
must "reaction of alice"
call POST "/api/$MEMO_RECIPE/reactions" "$bob" '{"reaction": {"reactionType": "🎉"}}'
must "reaction of bob"
call PATCH "/api/$MEMO_BOOK/relations" "$admin" "$(jq -nc --arg memo "$MEMO_BOOK" --arg related "$MEMO_RECIPE" \
  '{relations: [{memo: {name: $memo}, relatedMemo: {name: $related}, type: "REFERENCE"}]}')"
must "relation"

# --- attachments: one on a memo, one with a Unicode name, one to delete later
pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
# attachment TOKEN VARIABLE FILENAME TYPE BASE64
attachment() {
  call POST /api/attachments "$1" "$(jq -nc --arg filename "$3" --arg type "$4" --arg content "$5" \
    '{filename: $filename, type: $type, content: $content}')"
  must "attachment $2"
  remember "$2" "$(field .name)"
}
attachment "$admin" ATTACHMENT_ADMIN pixel.png image/png "$pixel"
call PATCH "/api/$MEMO_RECIPE/attachments" "$admin" "$(jq -nc --arg name "$ATTACHMENT_ADMIN" '{attachments: [{name: $name}]}')"
must "attach"
attachment "$alice" ATTACHMENT_ALICE 'заметка 日本語.txt' text/plain "$(printf 'hello unicode' | base64)"
attachment "$bob" ATTACHMENT_BOB bob.png image/png "$pixel"

# --- a share link
call POST "/api/$MEMO_TRAVEL/shares" "$admin" '{}'
must "share"

# --- Spaces: Team (alice admin, bob user), Alpha and Beta (alice user), an open invitation for carol
# space VARIABLE TITLE
space() {
  call POST /api/spaces "$admin" "$(jq -nc --arg title "$2" '{title: $title, description: ($title + " space")}')"
  must "space $2"
  remember "$1" "$(field .name)"
}
# join SPACE USERNAME ROLE TOKEN invites a user, who accepts.
join() {
  call POST "/api/$1/invitations" "$admin" "$(jq -nc --arg invitee "users/$2" --arg role "$3" '{invitee: $invitee, role: $role}')"
  must "invite $2"
  call POST "/api/$(field .name):accept" "$4" '{}'
  must "accept $2"
}
space SPACE_TEAM Team
space SPACE_ALPHA Alpha
space SPACE_BETA Beta
join "$SPACE_TEAM" alice ADMIN "$alice"
join "$SPACE_TEAM" bob USER "$bob"
join "$SPACE_ALPHA" alice USER "$alice"
join "$SPACE_BETA" alice USER "$alice"
call POST "/api/$SPACE_BETA/invitations" "$admin" '{"invitee": "users/carol", "role": "USER"}'
must "invite carol"

# team_memo VARIABLE VISIBILITY CONTENT creates one of bob's memos in Team.
team_memo() {
  memo "$bob" "$1" "$(jq -nc --arg space "$SPACE_TEAM" --arg visibility "$2" --arg content "$3" \
    '{content: $content, visibility: $visibility, space: $space}')"
}
team_memo TEAM_BOB_SPACE SPACE 'Bob team note: server crash debug log. #team'
team_memo TEAM_BOB_PROTECTED PROTECTED 'Bob protected team note. #team'
team_memo TEAM_BOB_PUBLIC PUBLIC 'Bob public team note. #team'
team_memo TEAM_BOB_PRIVATE PRIVATE 'Bob private note kept in the team space. #secret'
team_memo TEAM_BOB_DELETE SPACE 'Bob note to be deleted by a space admin.'
team_memo TEAM_BOB_ARCHIVE SPACE 'Bob note to be archived by a space admin.'
team_memo TEAM_BOB_MOVE SPACE 'Bob note to be moved by a space admin.'
memo "$bob" TEAM_BOB_COMMENT "$(jq -nc --arg space "$SPACE_TEAM" --arg parent "$TEAM_BOB_SPACE" \
  '{content: "Bob comment inside the team space.", visibility: "SPACE", space: $space, parent: $parent}')"
memo "$alice" ALPHA_ALICE "$(jq -nc --arg space "$SPACE_ALPHA" '{content: "Alice alpha note. #alpha", visibility: "SPACE", space: $space}')"

call PATCH "/api/$TEAM_BOB_SPACE?updateMask=pinned" "$alice" "$(jq -nc --arg name "$TEAM_BOB_SPACE" '{name: $name, pinned: true}')"
remember PREVIOUS_SPACE_ADMIN_EDIT_CODE "$CODE"

# --- a saved view, a webhook, user settings
call POST /api/users/alice/views "$alice" '{"title": "Work", "filter": "tag in [\"work\"]", "icon": {"emoji": "💼"}}'
must "view"
call POST /api/users/alice/webhooks "$alice" '{"displayName": "Hook", "url": "https://example.com/hook"}'
must "webhook"
remember WEBHOOK_ALICE "$(field .name)"
call PATCH '/api/users/alice/settings/GENERAL?updateMask=locale,memo_visibility' "$alice" \
  '{"name": "users/alice/settings/GENERAL", "generalSetting": {"locale": "fr", "memoVisibility": "PROTECTED"}}'
must "user setting"
call PATCH '/api/users/alice/settings/TAGS?updateMask=tags' "$alice" \
  '{"name": "users/alice/settings/TAGS", "tagsSetting": {"tags": {"secret": {"blurContent": true}}}}'
must "user tags"

# --- AI providers. The OPENAI one has an endpoint without a path, which later releases complete.
call PATCH /api/instance/settings/AI "$admin" "$(jq -nc --arg mock "http://$MOCK_AI" '{
  name: "instance/settings/AI",
  aiSetting: {
    providers: [
      {id: "rootopenai", title: "Root OpenAI", type: "OPENAI", endpoint: $mock, apiKey: "sk-test-rootopenai-000000"},
      {id: "compat", title: "Compat", type: "OPENAI_COMPATIBLE", endpoint: ($mock + "/v1"), apiKey: "sk-test-compat-000000"}
    ],
    textGeneration: {providerId: "rootopenai", model: "mock-chat"}
  }
}')"
must "AI setting"

# --- an identity provider
call POST /api/identity-providers "$admin" '{
  "type": "OAUTH2", "title": "Mock SSO",
  "config": {"oauth2Config": {
    "clientId": "cid", "clientSecret": "csecret",
    "authUrl": "https://sso.example.test/auth", "tokenUrl": "https://sso.example.test/token",
    "userInfoUrl": "https://sso.example.test/userinfo", "scopes": ["openid"],
    "fieldMapping": {"identifier": "sub", "displayName": "name", "email": "email"}
  }}
}'
must "identity provider"
remember IDENTITY_PROVIDER "$(field .name)"

# --- the general setting last: a custom profile, and password sign-in turned off.
# The whole setting is sent, which every release takes as a replacement.
call GET /api/instance/settings/GENERAL "$admin"
must "read general setting"
call PATCH /api/instance/settings/GENERAL "$admin" "$(jq -c '{
  name: "instance/settings/GENERAL",
  generalSetting: (.generalSetting + {customProfile: {title: "Upgrade Lab", description: "seeded before the upgrade"}, disallowPasswordAuth: true})
}' <<<"$BODY")"
must "general setting"

printf 'seeded %s\n' "$BASE"
