# OpenAI and Anthropic over net/http

Status: Implemented (unreleased)

Date: 2027-01-01

Related: [Memo semantic search](memo-semantic-search.md), [Declarative configuration](declarative-configuration.md)

## Decision

Replace the OpenAI and Anthropic Go SDKs with small HTTP calls in [provider/ai](../../provider/ai) for the seven operations
Memos already uses. Keep Google's GenAI SDK and all Gemini calls as they are. An existing installation should keep working
with the same endpoint, key, model and settings, including local services and proxies.

The [catalog](../../provider/ai/catalog.go) still selects the protocol, capabilities and compatibility fallbacks. No new
provider types, settings, build variants, dependencies, public API fields or storage changes are needed. Keep the embedding
identity unchanged so upgrading does not trigger a reindex.

## Why these two SDKs

The unpacked Linux arm64 image grew from 70.77 MB in `26.11.2` to 93.84 MB in `26.11.3`. The entire 23.07 MB increase was
in the executable, including 0.93 MB of additional embedded web assets. With the rest of `26.11.3` fixed, restoring the old
audio-only integrations and SDK versions reduced the executable by 20.58 MB. The OpenAI upgrade alone accounted for 10.94 MB
with the old audio calls unchanged. Adding Anthropic accounted for another 9.11 MB.

A separate experiment on `d80fe6830` used the [Dockerfile](../../scripts/Dockerfile) build flags, Go 1.27.5, Linux arm64
and identical placeholder web assets. Each row compares a build with the indicated calls and imports removed against the
same full build. Sizes are decimal MB before compression.

| Removed | Reduction |
| --- | ---: |
| OpenAI | 18.42 MB |
| Anthropic | 9.18 MB |
| Google GenAI | 1.57 MB |
| All three | 29.36 MB |

Keeping just the three blank imports retained 25.89 MB of that 29.36 MB. The generated packages register types during
initialization, including types for APIs Memos never calls. Turning AI off at runtime or wrapping the SDKs leaves that cost
in the binary. Removing both imports also means owning request encoding, retries and error interpretation. The table measures
what can be removed before adding replacement code.

### Measured result

Two local Linux arm64 images built from `cd35c4aa3`, before and after the replacement, used the same release frontend
bundle, Go 1.27.5 build flags and version metadata. Both reused the Alpine 3.21 and runtime package layers from
`neosmemo/memos:26.12.0-rc.2`. Only the executable changed size.

| Metric | Before | After | Reduction |
| --- | ---: | ---: | ---: |
| Executable | 86.97 MB | 59.83 MB | 31.2% |
| Docker image, unpacked | 96.20 MB | 69.06 MB | 28.2% |
| Sum of individually gzipped image layers | 30.58 MB | 25.44 MB | 16.8% |

The compressed sizes use Go's default gzip compression on exported Docker layers. Registry compression can differ.

## Compatibility baseline

The baseline is what Memos sends and accepts with [openai-go v3.108.0](https://github.com/openai/openai-go/tree/v3.108.0)
and [anthropic-sdk-go v2.15.0](https://github.com/anthropics/anthropic-sdk-go/tree/v2.15.0). The findings below come from
the pinned module sources and requests recorded by a local HTTP server using synthetic inputs. The SDKs also accept numeric
model IDs and error codes, and quoted embedding indices and values. Keep those conversions for compatible services.
SDK telemetry, runtime headers and user-agent strings are outside the contract.

### Endpoint and credentials

Keep [setting resolution](../../provider/ai/setting.go) as the only place that supplies default base paths. A bare Ollama host
gets `/v1`. An OpenAI-compatible endpoint with no default keeps the path the administrator supplied. Anthropic normalization
removes a trailing `/v1` because its operations include that segment. Append the relative paths below to the resolved base,
preserving prefixes such as `/gateway/team/v1/`. Keep the existing rejection of queries and fragments in configured endpoints.
Encode pagination values as query parameters. Never use a provider response to choose the next host or path.

Use the existing HTTP client and redirect refusal. Send `Accept: application/json` and the appropriate body content type.
Use only the configured key. Ignore SDK environment variables, custom environment headers and CLI credentials.

| Protocol | With a key | Without a key where allowed |
| --- | --- | --- |
| OpenAI, including DeepSeek ASR | `Authorization: Bearer <key>` | Omit authorization |
| Anthropic | Both `Authorization: Bearer <key>` and `x-api-key: <key>` | Omit both |

Send `anthropic-version: 2026-10-21` on both Anthropic operations, including keyless requests. This is the value observed
with the pinned SDK. Keep the catalog's key requirements unchanged.

### Operations

| Protocol | Request relative to the resolved base | Behavior to preserve |
| --- | --- | --- |
| OpenAI | `GET models` | Read one page of `data[].id`. An empty array is valid. Missing or null data is an unusable response. |
| Anthropic | `GET v1/models?limit=1000` | Read IDs and follow [pagination](https://platform.claude.com/docs/en/api/models/list) using `after_id=last_id`. Stop on explicit `has_more: false`, empty or missing data, a missing cursor or 2,000 collected IDs. An absent `has_more` alone does not end a page. |
| OpenAI | `POST chat/completions` | Send the model, system and user messages with string content, and `response_format.type=json_object`. Read the first choice's message content only when its finish reason is `stop`. |
| Anthropic | `POST v1/messages` | Send the model, `max_tokens=16000`, system text blocks and one user message with text blocks. Set `output_config.format.type=json_schema` and its `schema` to the existing tag schema. Require `end_turn` and concatenate text blocks in order. |
| OpenAI | `POST embeddings` | Send the model, an array of input strings even for one text, and [`encoding_format=float`](https://developers.openai.com/api/reference/resources/embeddings/methods/create). Restore input order by index and retain count, index, dimension and nonempty-vector checks. Keep zero-vector handling in the indexer. |
| OpenAI | `POST audio/transcriptions` | Send the existing multipart file and model, plus a nonempty prompt if supplied. Preserve filename sanitization and the normalized audio media type. Model-specific fields are described below. |
| DeepSeek | `POST v1/tools/asr` | Keep the existing path selection so a base ending in `/v1` gets only `tools/asr`. Upload only the file. Preserve audio conversion, duration and size checks, missing-text handling and the 400/413 mappings. |

Keep sorting, deduplication and the 2,000-model limit in [ListModels](../../provider/ai/models.go). Keep the server's
manual-entry behavior for a missing listing endpoint and for a 403 from the named OpenAI provider. A 403 from an
OpenAI-compatible service can still indicate a bad key and must not get that exception.

Keep the [tag prompt and validation](../../provider/ai/suggest_tags.go). Only types marked `LenientJSON` get a second
request on HTTP 400 or 422. Omit the entire `response_format` or `output_config` field on that request. This covers
OpenRouter, Ollama and the two compatible types. Keep extracting the JSON object from surrounding prose or code fences.
HTTP 401 and 403, truncated answers and invalid results do not trigger this fallback.

For `gpt-transcribe`, send a supplied language as `languages[]` and omit both `language` and `response_format`.
For other models, send `response_format=json` and an optional `language`. Read `text` and `language`, overriding the latter
with the single detected code only when `languages` has exactly one entry.

## Implementation

Keep request and response structs next to the calls in [text.go](../../provider/ai/text.go),
[models.go](../../provider/ai/models.go) and [embed.go](../../provider/ai/embed.go). Define only the fields Memos consumes
and ignore additional fields. Keep multipart construction in the [OpenAI](../../provider/ai/stt/openai/openai.go) and
[DeepSeek](../../provider/ai/stt/deepseek/deepseek.go) transcription packages.

Share [one request loop](../../provider/ai/http.go) for sending a prepared body, setting protocol headers, handling retries, closing
responses and decoding JSON or a provider error. Give the transcription packages a narrow way to post multipart data
through that loop. Keep their existing HTTP client injection. The loop needs no provider registry, streaming API, general
SDK options or new package. Leave the Gemini client and its error classification intact.

### Attempts and timeouts

Match the pinned [OpenAI request loop](https://github.com/openai/openai-go/blob/v3.108.0/internal/requestconfig/requestconfig.go)
and [Anthropic request loop](https://github.com/anthropics/anthropic-sdk-go/blob/v2.15.0/internal/requestconfig/requestconfig.go)
for these operations.

- Respect the caller's context during requests and waits. Keep the model picker deadline at 15 seconds and the save check
  at 30 seconds per changed connection. Both use `WithSingleAttempt`, so each page gets one attempt. Normal pagination
  and the explicit structured-output fallback are separate from transport retries.
- Keep per-request client timeouts of 45 seconds for text, five minutes for local text, 60 seconds for embeddings and
  two minutes for transcription. Preserve the separate indexer backoff.
- For replayable requests, allow two retries after a connection failure or HTTP 408, 409, 429 or 5xx. An explicit
  `x-should-retry: true` or `false` overrides the status rule. Never retry a refused redirect, a canceled context or a
  local encoding error. Anthropic can retry a dropped body unless the server forbids it. OpenAI returns the read error.
- Prefer `Retry-After-Ms`, then `Retry-After` in seconds or as an HTTP date. OpenAI stops retrying when the requested
  delay exceeds two minutes. Anthropic honors the server delay subject to cancellation. Otherwise start at 500 ms,
  double for the next retry and subtract up to 25% jitter.
- Encode once and replay the same bytes, including the multipart boundary and file contents. Both existing transcription
  paths sent the complete upload three times when the recorder returned two transient failures. Close each response
  before waiting. Retain the server's 25 MiB input limit and DeepSeek's 8 MiB post-conversion limit.

### Failure handling

Translate provider errors into the existing [Failure](../../provider/ai/failure.go) categories at the HTTP boundary.
Keep a wrapped error recognizable by `ClassifyFailure` and the structured-output fallback. Preserve the HTTP status,
validated machine code and validated request ID. Keep provider messages, raw bodies, credentials and failed decoding
input out of logs and RPC responses.

- OpenAI uses `error.code` (including numeric codes rendered as strings), then `error.type`, and `x-request-id`.
  Retain the special quota, key and missing-model mappings before falling back to the HTTP status.
- Anthropic uses `error.type` and `request-id`. Preserve its authentication, permission, billing, rate-limit and overload
  mappings. Keep the existing handling of timeouts, redirects and unreachable endpoints.
- Preserve observed differences for malformed replies. Both clients classified an empty HTTP 500 body by status and
  rejected a successful model list served as `text/plain`. Accept JSON media types including `+json`. For HTTP 403 with
  a string-valued `error`, OpenAI returned a decode failure and Anthropic returned an authentication failure. Pin this
  difference in tests because a changed classification can change whether [saving settings](../../server/api/instance_service_ai.go)
  succeeds. Any change to that policy deserves a separate decision.

The [embedding runner](../../core/memoembedding/runner.go) isolates rejected inputs but backs off after provider failures.
Keep that distinction. Replace the SDK-specific error in its test with a provider-level rejection. Use the same failure
representation in provider tests so no test-only import keeps either SDK in the module graph.

## Verification and rollout

1. Add characterization tests alongside the existing provider tests and run them on the SDK implementation first. Use
   `httptest` and synthetic keys, text and audio. Compare methods, escaped paths, queries, relevant headers, decoded JSON,
   multipart fields and file bytes. Ignore field order and random boundaries across independent requests.
2. Exercise all seven operations through Memos entry points. Cover proxies with and without a version suffix, keyless
   services, environment isolation, a cursor containing `+/`, both transcription formats and the `LenientJSON` fallback.
   Include rejected credentials, missing models, quota, malformed replies, canceled waits, retry overrides, upload replay
   and single-attempt checks. Assert call counts, returned values and classified failures.
3. Switch one protocol at a time and run the same tests unchanged. Verify settings save and model selection, tag suggestions,
   transcription and semantic search through the existing service and core suites. Run the repository's provider, core and
   server race checks, including Gemini coverage. Remove SDK imports and tidy the module with the repository Go version.
   Check both the executable dependency list and test imports. Leave dependencies used elsewhere in place.
4. Build the original and replacement revisions with the same Go toolchain, architecture, build flags, version strings,
   frontend bundle and runtime base layers. Record executable bytes, unpacked image size and compressed layer size separately.
   Report the measured delta alongside the compatibility results. Use the measured result above as the baseline for later comparisons.

The change requires no data migration or operator action. A regression can be rolled back by restoring the previous binary.
