# API Changelog

Breaking and deprecated changes to the public API in `proto/api/`, newest release first. Additive changes are not listed.

Record schema, REST route, and behavior breaks here. API compatibility is checked during review.

Add entries under a `## Unreleased` heading. After the release ships, rename it to the release tag.

`IdentityProvider`, `InstanceSetting`, and `User` are also the declarative configuration file format. When a break removes or
renames a field a configuration file can set, say that files setting it are rejected from this release and what to write
instead, and update `core/configuration/testdata/compat/` in the same change. After a release ships, copy
`testdata/compat/unreleased/` to a directory named for the release tag.

```markdown
## Unreleased

### Breaking

- `MemoService.ListShortcuts`: removed. Use `UserService.ListMemoViews`.
- `InstanceSetting.StorageSetting.upload_size_limit_mb`: removed. Configuration files that set `uploadSizeLimitMb` are
  rejected from this release; set the `UPLOAD_BYTES` usage limit instead.

### Deprecated

- `Memo.unassigned`: use an unset `Memo.space`. Removed in a later release.
```

## Unreleased

### Breaking

- When `disallowPasswordAuth` is true, `AuthService.SignIn` rejects password sign-in for everyone, including admins.
  `UserService.CreateUser` (including first-time setup) and `UserService.UpdateUser` with a password update also return
  `PERMISSION_DENIED`. Before upgrading, verify that an admin can sign in through SSO. The `/auth/admin` page is gone.
  Existing sessions and personal access tokens remain valid. For setup and recovery, see the
  [configuration amendment](../../docs/design/declarative-configuration.md#amendments).
- `MemoService.CreateMemo` and `MemoService.UpdateMemo` return HTTP 413 instead of 429 on the REST API when memo
  content exceeds the byte limit. The message includes the limit. Clients can still identify this refusal by
  `QUOTA_EXCEEDED` with metric `MEMO_CONTENT_BYTES`.
- Existing Space `ADMIN` members can now manage other users' `NORMAL` memos and comments in their Space with
  `SPACE`, `PROTECTED`, or `PUBLIC` visibility. This includes changing visibility, moving, archiving, and deleting
  memos and managing share links where allowed. Review Space roles before upgrading. When a Space admin archives
  another user's memo or makes it private, `MemoService.UpdateMemo` returns only the memo name.
- When an administrator edits another user's memo, new mentions identify the editor as the sender. Update and
  deletion webhooks use the author's read permissions and are skipped if the author cannot read the memo.
- `AuthService.SignIn` with `sso_credentials` and `UserService.CreateLinkedIdentity` reject a `redirect_uri` that is not
  `/auth/callback` on the configured instance URL. Instances without an instance URL accept any redirect URI, as before.
- When changing an AI provider's type or endpoint through `UpdateInstanceSetting`, supply its API key again.
  Updates to the same connection still accept an empty key to keep the stored credential.
- The `AI` instance setting is admin only. `GetInstanceSetting` no longer returns it, with hidden fields, to other
  signed-in users; they read which AI features are ready from the new `InstanceProfile.ai_features`.
- An AI capability is on when it is set and off when it is unset. `InstanceSetting.TranscriptionConfig` and
  `TextGenerationConfig` require both `provider_id` and `model`; an empty `provider_id` no longer means off, and
  the transcription model is no longer chosen by the server when left empty. A stored transcription setting
  without a model reads as off: set its provider and model again.
- When replacing the whole `AI` setting, omitting `transcription` or `text_generation` turns that capability off.
  A partial update keeps capabilities outside the mask.
- `UpdateInstanceSetting` lists the models of each AI provider that is new or whose type, endpoint or key changed,
  and refuses the save when the key is rejected, the endpoint cannot be reached or redirects, or the provider does not
  answer in time. The error carries an `AI_*` `google.rpc.ErrorInfo` reason.
- `InstanceSetting.AIProviderType` names the service a provider connects to instead of the protocol its endpoint
  speaks. `OPENAI` is OpenAI itself; other services that speak the OpenAI API use their own type (`DEEPSEEK`,
  `OPENROUTER`, `OLLAMA`) or `OPENAI_COMPATIBLE`. An `OPENAI` provider with another endpoint keeps working, as OpenAI
  behind a proxy, but is offered only what OpenAI serves: change its type to describe the real service.
  `AIService.ListAIProviderTypes` describes every type.
- An AI provider endpoint equal to its type's default is stored, and returned, as empty. The `*_COMPATIBLE` types
  require an endpoint; `OLLAMA` and the `*_COMPATIBLE` types accept an empty API key.
- An AI provider endpoint without a path takes the path of its type's default endpoint, when saved and when a stored
  setting is used: `/v1` for `OPENAI` and `OLLAMA`, `/api/v1` for `OPENROUTER`, `/v1beta` for `GEMINI`. An `OPENAI`
  provider whose server answers at the root of its address is called under `/v1` from this release; change its type to
  `OPENAI_COMPATIBLE`, whose endpoint is used as written. `ANTHROPIC` and `ANTHROPIC_COMPATIBLE` endpoints drop a
  trailing `/v1`, which the Messages API adds.
- `UpdateInstanceSetting` refuses an AI provider endpoint with a query or fragment; neither was ever sent to the
  provider. Configuration files that set one are rejected from this release.
- `UpdateInstanceSetting` refuses a capability whose provider type cannot serve it, such as an `ANTHROPIC` provider
  for transcription.
- Removed `InstanceSetting.MemoRelatedSetting`, `memo_related_setting`, and the `MEMO_RELATED` key.
  Reactions now use the full Unicode emoji picker. Configuration files declaring `instance/settings/MEMO_RELATED` or
  `memoRelatedSetting` are rejected; remove that setting from configuration files. Stored reactions are preserved.
- A comment is a memo with a `parent`, and the comment-specific surface is removed:
  - `MemoService.ListMemos` returns comments. Add `parent == null` to `filter` to list top-level memos only, the
    previous behavior. `filter` gains the field `parent` (a memo resource name, or `null`); it supports `==` and
    comparisons against `null`. `UserService.GetUserStats` and `ListUserStats` count comments unless their `filter`
    excludes them the same way.
  - `MemoService.ListMemoComments` and `ListMemoCommentsRequest`/`ListMemoCommentsResponse` are removed, with
    `GET /api/memos/{memo}/comments`. Use `ListMemos` with `filter: parent == "memos/{memo}"`. Each comment is listed
    by its own audience; the listing neither requires nor grants access to the parent.
  - `MemoService.CreateMemoComment` and `CreateMemoCommentRequest` are removed, with
    `POST /api/memos/{memo}/comments`. Use `CreateMemo` with `memo.parent` set; `Memo.parent` is now settable on
    creation and immutable afterwards. The created memo's `parent` is populated in the response.
  - `MemoRelation.Type.COMMENT` is removed and its number reserved. `Memo.relations`, `ListMemoRelations` and
    `SetMemoRelations` carry `REFERENCE` relations only. Read `Memo.parent` for a comment's parent and the new
    `Memo.comment_count` for the number of comments on a memo.
  - The MCP tools `memo_list_memo_comments` and `memo_create_memo_comment` are removed; `memo_list_memos` and
    `memo_create_memo` cover them.
- `IdentityProviderService.UpdateIdentityProvider` returns `INVALID_ARGUMENT` for an `update_mask` path other than
  `title`, `identifier_filter` or `config`. Such paths were ignored before.
- `UserService.UpdateUserNotification` and `DeleteUserNotification` return `INVALID_ARGUMENT` for a notification ID that
  is not a positive 32-bit integer. An ID from -2147483648 through 0 returned `NOT_FOUND` before. An ID outside the
  32-bit range was truncated to 32 bits, so the call returned `NOT_FOUND` or `PERMISSION_DENIED`, or acted on another of
  the caller's own notifications.
- `AttachmentService.DeleteAttachment` lets an instance admin delete another user's attachment, as
  `BatchDeleteAttachments` does. A caller who is neither the uploader nor an admin gets `PERMISSION_DENIED` instead of
  `NOT_FOUND`.
- `UserService.CreatePersonalAccessToken` returns `INVALID_ARGUMENT` for a negative `expires_in_days`, which created a
  token that never expires before, and for a value that puts the expiry after the year 9999, which returned `INTERNAL`
  before.
- `AttachmentService.UpdateAttachment` returns `INVALID_ARGUMENT` when `update_mask` has a path other than `filename`.
  Other paths were ignored before.
- `UserService.UpdateUserSetting` rejects unsupported `GENERAL` paths with `INVALID_ARGUMENT` instead of ignoring them.
  The supported fields are `locale`, `memo_visibility`, `theme` and `save_media_metadata`. REST `PATCH` without
  `updateMask` now applies the inferred fields for `GENERAL`, `TAGS` and `EDITOR`. Existing short paths still work
  alongside `general_setting.locale`, `tags_setting.tags` and `editor_setting.source_mode`.
- `UserService.UpdateUserWebhook` returns `INVALID_ARGUMENT` when `update_mask` has a path other than `url`, `display_name`
  or `signing_secret`. Other paths were ignored before.
- `MemoService.UpdateMemo` and `UserService.UpdateUser` return `INVALID_ARGUMENT` when `update_mask` names `state` and the
  value is not `NORMAL` or `ARCHIVED`, or, for a user, names `role` and the value is not `ADMIN` or `USER`. A missing or
  misspelled value was saved as `NORMAL` or `USER` before.
- `InstanceService.UpdateInstanceSetting` applies `update_mask`, which was ignored before. Paths are relative to the
  setting, such as `general_setting.disallow_password_auth`; fields the mask does not name keep their stored values, and
  a path that is not a field of the setting returns `INVALID_ARGUMENT`. A REST `PATCH` without `updateMask` now changes
  only the fields in its body instead of replacing the whole setting. An explicit `?updateMask=` or `?update_mask=`
  returns HTTP 400. To clear a field, send it as `null` or name it in `updateMask`. To replace the whole setting,
  send `updateMask=general_setting` (the value field of the setting). A missing or empty mask over gRPC or Connect
  still replaces the whole setting.
- `MemoService.CreateMemo` keeps `Memo.pinned`. It was ignored before, so a memo created with `pinned: true` was not
  pinned.
- `MemoService.ListMemos` sorts by the memo's UID when `order_by` names `name`, ascending unless `desc` is given. It sorted
  by creation time before. Use `create_time desc` instead of `name` or `name desc`, and `create_time asc` instead of
  `name asc`, to keep that order. `pinned` after `name` has no effect; put it first to list pinned memos first.

## 26.10.0

### Breaking

- `UserService.ExportMemos` and `ExportMemosRequest` are removed. Export is an instance-administrator download at
  `GET /file/users/{username}/export`, authenticated like attachments (Bearer header or session cookie), streaming the
  archive with `Content-Disposition`. One export runs at a time per instance; a second request receives `429`. Members
  ask an administrator for their archive. `ImportMemos` is unchanged.
- Access tokens are now bound to the user's password hash and become invalid immediately after a password change or
  an administrator password reset. Pre-upgrade access tokens are also rejected; clients must refresh them or sign in
  again. The browser session that changes its own password can still refresh; other refresh sessions are revoked.
- Usage limits replace the instance-wide upload size and memo content caps. `StorageSetting.upload_size_limit_mb`
  and `MemoRelatedSetting.content_length_limit` are removed and old values are not migrated. The limits are the
  `USAGE_LIMITS` instance setting, `instance/settings/USAGE_LIMITS`, an ordered list of entries read and replaced whole
  through `GetInstanceSetting` and `UpdateInstanceSetting`; the first entry naming a user applies, the last entry
  applies to all users. The `usageLimits/{usage_limit}` resource and its five RPCs do not exist. `UserUsage` returns
  the limit set in effect as `limits` plus `limit_index`. Exceeding a limit returns `RESOURCE_EXHAUSTED` with reason
  `QUOTA_EXCEEDED` and metadata `metric`, `limit`, and `usage`.
- `MemoRelatedSetting.enable_double_click_edit` is removed; double-click editing is now a per-browser preference in
  the web client and is no longer an instance setting. `MemoRelatedSetting` keeps the single field `reactions = 1`.
- The deployment configuration files under `/etc/secrets` (`memos-idp-*.json`, `memos-instance-setting-*.json`)
  introduced in v0.31.0 are no longer read, and the stored values they overrode take effect again. Identity providers,
  instance settings, bootstrap users, and their linked identities are declared instead as `memos.api.Configuration`
  documents in the configuration directory (`--config-dir` or `MEMOS_CONFIG_DIR`, default `/etc/memos/config`), applied
  at startup unless `--config-apply=off`, or through `memos config plan` and `memos config apply`. Keep an identity
  provider's UID when moving it so linked accounts keep working. An API write that changes a field a file manages
  returns `FAILED_PRECONDITION` with `ErrorInfo{reason: MANAGED_BY_CONFIGURATION}` naming the file and fields;
  `GET /api/instance/configuration` (administrators) lists what is managed.
- `CreateIdentityProvider` and `UpdateIdentityProvider` validate the provider as it will be stored and return
  `INVALID_ARGUMENT` when it has no title, an invalid `identifier_filter`, no `client_id`, a non-absolute or non-HTTP(S)
  `auth_url`, `token_url`, or `user_info_url`, an empty scope entry, or no `field_mapping.identifier`. A request that
  omitted `config` or `field_mapping` previously failed with `INTERNAL`.
- `UpdateInstanceSetting` for `STORAGE` requires every new or changed S3 storage to have `endpoint`, `region`, `bucket`,
  `access_key_id`, and `access_key_secret` (an empty secret still keeps the stored one). For `GENERAL`,
  `week_start_day_offset` must be between -1 and 6. `BASIC` cannot be written. Notification validation errors name
  fields in proto form (`smtp_host`, `use_tls`).
- The API no longer carries a `v1` version marker. Every client must update its paths:
  - REST routes move from `/api/v1/...` to `/api/...` (for example `GET /api/memos`). Server-sent events move from
    `/api/v1/sse` to `/api/sse`.
  - The proto package `memos.api.v1` is now `memos.api`, so Connect and gRPC procedures move from
    `/memos.api.v1.<Service>/<Method>` to `/memos.api.<Service>/<Method>`.
  - Resource types move from `memos.api.v1/<Type>` to `memos.api/<Type>`.
  - The `domain` of `google.rpc.ErrorInfo` details is now `memos.api`.
  - For this release only, requests to `/api/v1/...` and `/memos.api.v1.*` return `410 Gone` with an `UNIMPLEMENTED`
    error that points here. The next release removes these routes.
- Field numbers in every message are renumbered from 1 in declaration order, and all `reserved` ranges are removed.
  JSON field names are unchanged; clients that use the binary protobuf encoding must regenerate from the new schema.
- Enum values are renumbered from 0 in declaration order, including `User.Role` (`ADMIN = 1`, `USER = 2`) and
  `UserSetting.Key` (`GENERAL = 1`, `WEBHOOKS = 2`, `TAGS = 3`). Clients that send numeric enum values must update them.
- Names now follow AIP conventions:
  - `MemoService`: `ListMemoAttachments`, `ListMemoRelations`, `ListMemoComments`, `CreateMemoComment`,
    `ListMemoReactions`, and `UpsertMemoReaction` take `parent` instead of `name` (REST path variable
    `{parent=memos/*}`). `ListMemoCommentsResponse.memos` is now `comments`. The nested `MemoRelation.Memo` type is
    now `MemoRelation.MemoRef`. The `MemoShare` resource singular/plural is now `memoShare`/`memoShares`.
  - `UserService.ListAllUserStats` is now `ListUserStats`. It requires a `parent`: `users/-` for all users (REST
    `GET /api/users/-/stats` instead of `GET /api/users:stats`) or `users/{user}` for one user. The response field
    `stats` is now `user_stats`.
  - `BatchGetUsersRequest.usernames` is now `names` and takes resource names (`users/{user}`), not bare usernames.
  - `PersonalAccessToken.created_at`, `expires_at`, and `last_used_at` are now `create_time`, `expire_time`, and
    `last_use_time`.
  - `LinkedIdentity.idp_name` and `extern_uid` are now `identity_provider` and `external_uid`;
    `CreateLinkedIdentityRequest.idp_name` is now `identity_provider`.
  - The `MemoView` and `UserNotification` resource singulars are now `memoView` and `userNotification`.
  - `UserStats.tag_count` is now `tag_counts`.
  - `MemoImportPlan`, `MemoImportReport`, and `MemoImportIssue` are now `ImportMemosPlan`, `ImportMemosReport`, and
    `ImportMemosIssue`. `ImportMemosPlan.memos` and `attachments` are now `memo_count` and `attachment_count`;
    `ImportMemosIssue.memo` is now `memo_uid`.
  - `UserNotification.SpaceInvitationPayload.State` is now `InvitationState`.
  - `UpdateUserSettingRequest.setting` and `ListUserSettingsResponse.settings` are now `user_setting` and
    `user_settings`; `UpdateInstanceSettingRequest.setting` and `BatchGetInstanceSettingsResponse.settings` are now
    `instance_setting` and `instance_settings`.
  - `SignInResponse.access_token_expires_at` and `RefreshTokenResponse.expires_at` are both now
    `access_token_expire_time`.
  - `SignInRequest.SSOCredentials` is now `SsoCredentials`, and its `idp_name` is now `identity_provider`.
