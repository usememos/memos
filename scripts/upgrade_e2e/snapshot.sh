#!/usr/bin/env bash

# Writes everything the seeded users can read through the API to a directory,
# one sorted JSON file per list. Run it before and after the upgrade and
# compare the two directories.
#
# Usage: snapshot.sh DIRECTORY

set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/upgrade_e2e/lib.sh
source "$SCRIPT_DIR/lib.sh"
# shellcheck disable=SC1091
source "$WORK/state.env"

out="$1"
mkdir -p "$out"

# dump FILE ROUTE TOKEN [JQ] saves a response, or the refusal when there is one.
dump() {
  call GET "$2" "$3"
  if [[ "$CODE" == "200" ]]; then
    jq --sort-keys "${4:-.}" <<<"$BODY" >"$out/$1.json"
  else
    jq --null-input --arg code "$CODE" --arg body "$BODY" '{code: $code, body: $body}' >"$out/$1.json"
  fi
}

for username in admin alice bob carol; do
  token_name="TOKEN_$username"
  token="${!token_name}"
  dump "memos-$username" '/api/memos?pageSize=200' "$token" '.memos |= sort_by(.name)'
  dump "memos-archived-$username" '/api/memos?pageSize=200&state=ARCHIVED' "$token" '.memos |= sort_by(.name)'
  dump "spaces-$username" '/api/spaces?pageSize=200' "$token" '.spaces |= sort_by(.name)'
  dump "views-$username" "/api/users/$username/views" "$token"
  dump "webhooks-$username" "/api/users/$username/webhooks" "$token"
  # A token records when it was last used, which reading the snapshot changes.
  dump "tokens-$username" "/api/users/$username/personalAccessTokens" "$token" \
    '.personalAccessTokens |= (map(del(.lastUseTime)) | sort_by(.name))'
  dump "notifications-$username" "/api/users/$username/notifications?pageSize=200" "$token"
  dump "settings-$username" "/api/users/$username/settings" "$token"
  dump "attachments-$username" '/api/attachments?pageSize=200' "$token" '.attachments |= sort_by(.name)'
  dump "invitations-$username" "/api/users/$username/spaceInvitations" "$token"
  dump "stats-$username" "/api/users/$username:getStats" "$token"
done

dump users '/api/users?pageSize=200' "$TOKEN_admin" '.users |= sort_by(.name)'
dump identity-providers /api/identity-providers "$TOKEN_admin"
for key in GENERAL STORAGE TAGS NOTIFICATION AI ACCESS USAGE_LIMITS; do
  dump "instance-$key" "/api/instance/settings/$key" "$TOKEN_admin"
done
for space in "$SPACE_TEAM" "$SPACE_ALPHA" "$SPACE_BETA"; do
  dump "members-${space#spaces/}" "/api/$space/members?pageSize=200" "$TOKEN_admin" '.spaceMembers |= sort_by(.name)'
  dump "invitations-${space#spaces/}" "/api/$space/invitations?pageSize=200" "$TOKEN_admin"
done
dump shares "/api/$MEMO_TRAVEL/shares" "$TOKEN_admin"
dump reactions "/api/$MEMO_RECIPE/reactions" "$TOKEN_admin"
dump relations "/api/$MEMO_BOOK/relations" "$TOKEN_admin"

# The shared memo as a visitor reads it, and the bytes of an attachment.
share_token="$(jq --raw-output '.memoShares[0].name | split("/") | last' "$out/shares.json")"
curl --silent "$BASE/api/shares/$share_token/memo" | jq --sort-keys . >"$out/shared-memo.json"
curl --silent --header "Authorization: Bearer $TOKEN_admin" "$BASE/file/attachments/${ATTACHMENT_ADMIN#attachments/}/pixel.png" |
  shasum -a 256 | cut -d' ' -f1 >"$out/attachment.sha256"

printf 'snapshot of %s: %s files\n' "$BASE" "$(find "$out" -type f | wc -l | tr -d ' ')"
