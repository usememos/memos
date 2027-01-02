package ai

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestSuggestTagsOverAnthropic(t *testing.T) {
	type message struct {
		Role    string
		Content []struct{ Type string }
	}
	type requestBody struct {
		OutputConfig json.RawMessage `json:"output_config"`
		MaxTokens    int             `json:"max_tokens"`
		System       []struct{ Type string }
		Messages     []message
	}
	var requests []requestBody
	refuseStructuredOutputs := false
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "/v1/messages", r.URL.Path)
		require.Equal(t, "2026-10-21", r.Header.Get("anthropic-version"))
		require.Equal(t, "Bearer key", r.Header.Get("Authorization"))
		require.Equal(t, "key", r.Header.Get("x-api-key"))
		var body requestBody
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		requests = append(requests, body)
		// A service that copies the Messages API without structured outputs refuses the parameter.
		if body.OutputConfig != nil && refuseStructuredOutputs {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"type":"error","error":{"type":"invalid_request_error","message":"unknown field"}}`)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"m","type":"message","role":"assistant","model":"claude","stop_reason":"end_turn",
			"content":[{"type":"text","text":"Here you go: {"},{"type":"thinking","thinking":"ignored"},{"type":"text","text":"\"tags\":[\"travel\"]}"}],"usage":{"input_tokens":1,"output_tokens":1}}`)
	}))
	defer upstream.Close()

	t.Run("native", func(t *testing.T) {
		requests = nil
		tags, err := SuggestTags(t.Context(), ProviderConfig{Type: ProviderAnthropic, Endpoint: upstream.URL, APIKey: "key"}, "claude", "Kyoto trip", []string{"travel", "work"})
		require.NoError(t, err)
		require.Equal(t, []string{"travel"}, tags)
		require.Len(t, requests, 1)
		want, err := json.Marshal(map[string]any{"format": map[string]any{"type": "json_schema", "schema": tagSuggestionSchema}})
		require.NoError(t, err)
		require.JSONEq(t, string(want), string(requests[0].OutputConfig))
		require.Len(t, requests[0].System, 1)
		require.Equal(t, "text", requests[0].System[0].Type)
		require.Len(t, requests[0].Messages, 1)
		message := requests[0].Messages[0]
		require.Equal(t, "user", message.Role)
		require.Len(t, message.Content, 1)
		require.Equal(t, "text", message.Content[0].Type)
		require.Equal(t, anthropicMaxTokens, requests[0].MaxTokens)
	})
	t.Run("compatible", func(t *testing.T) {
		requests, refuseStructuredOutputs = nil, true
		tags, err := SuggestTags(t.Context(), ProviderConfig{Type: ProviderAnthropicCompatible, Endpoint: upstream.URL, APIKey: "key"}, "claude", "Kyoto trip", []string{"travel"})
		require.NoError(t, err)
		require.Equal(t, []string{"travel"}, tags)
		require.Len(t, requests, 2, "retried without structured outputs")
		require.Nil(t, requests[1].OutputConfig)
	})
}

func TestSuggestTagsRetriesWithoutJSONModeForCompatibleServers(t *testing.T) {
	var formats []map[string]string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages       []struct{ Role, Content string }
			ResponseFormat map[string]string `json:"response_format"`
		}
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		require.Equal(t, "/proxy/v1/chat/completions", r.URL.Path)
		require.Equal(t, http.MethodPost, r.Method)
		require.Len(t, body.Messages, 2)
		require.Equal(t, "system", body.Messages[0].Role)
		require.Equal(t, "user", body.Messages[1].Role)
		require.NotEmpty(t, body.Messages[1].Content)
		formats = append(formats, body.ResponseFormat)
		if body.ResponseFormat != nil {
			w.WriteHeader(http.StatusUnprocessableEntity)
			_, _ = io.WriteString(w, `{"error":{"message":"response_format is not supported"}}`)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, "{\"choices\":[{\"index\":0,\"finish_reason\":\"stop\",\"message\":{\"role\":\"assistant\",\"content\":\"```json\\n{\\\"tags\\\":[\\\"work\\\"]}\\n```\"}}]}")
	}))
	defer upstream.Close()

	tags, err := SuggestTags(t.Context(), ProviderConfig{Type: ProviderOpenAICompatible, Endpoint: upstream.URL + "/proxy/v1/"}, "llama", "Standup notes", []string{"work"})
	require.NoError(t, err)
	require.Equal(t, []string{"work"}, tags)
	require.Equal(t, []map[string]string{{"type": "json_object"}, nil}, formats)

	// A named service with a JSON mode does not get the second attempt.
	formats = nil
	_, err = SuggestTags(t.Context(), ProviderConfig{Type: ProviderDeepSeek, Endpoint: upstream.URL + "/proxy/v1/", APIKey: "k"}, "deepseek", "Standup notes", []string{"work"})
	require.Error(t, err)
	require.Len(t, formats, 1)
}

func TestSuggestTagsDoesNotRetryAuthOrTruncatedResponses(t *testing.T) {
	for _, tc := range []struct {
		name     string
		provider ProviderType
		status   int
		body     string
		want     FailureKind
	}{
		{"unauthorized", ProviderOpenAICompatible, 401, `{"error":{"code":"invalid_api_key"}}`, FailureAuth},
		{"forbidden", ProviderAnthropicCompatible, 403, `{"error":{"type":"permission_error"}}`, FailureAuth},
		{"length", ProviderOpenRouter, 200, `{"choices":[{"finish_reason":"length","message":{"content":"{\"tags\":[]}"}}]}`, FailureResponse},
		{"max tokens", ProviderAnthropicCompatible, 200, `{"stop_reason":"max_tokens","content":[{"type":"text","text":"{\"tags\":[]}"}]}`, FailureResponse},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				calls.Add(1)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer upstream.Close()
			_, err := SuggestTags(t.Context(), ProviderConfig{Type: tc.provider, Endpoint: upstream.URL, APIKey: "key"}, "m", "draft", nil)
			require.Error(t, err)
			require.Equal(t, tc.want, ClassifyFailure(err).Kind)
			require.EqualValues(t, 1, calls.Load())
		})
	}
}

func TestOpenAIClientIgnoresServerEnvironment(t *testing.T) {
	t.Setenv("OPENAI_API_KEY", "env-key")
	t.Setenv("OPENAI_ORG_ID", "env-org")
	t.Setenv("OPENAI_PROJECT_ID", "env-project")
	t.Setenv("OPENAI_CUSTOM_HEADERS", "X-Internal-Token: secret\nAuthorization: Bearer env-header")
	var headers []http.Header
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		headers = append(headers, r.Header.Clone())
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"object":"list","data":[{"id":"b"},{"id":"a"}]}`)
	}))
	defer upstream.Close()

	models, err := ListModels(t.Context(), ProviderConfig{Type: ProviderOllama, Endpoint: upstream.URL})
	require.NoError(t, err)
	require.Equal(t, []string{"a", "b"}, models)
	_, err = ListModels(t.Context(), ProviderConfig{Type: ProviderOpenAI, Endpoint: upstream.URL, APIKey: "configured"})
	require.NoError(t, err)

	require.Len(t, headers, 2)
	for _, header := range headers {
		require.Empty(t, header.Get("OpenAI-Organization"))
		require.Empty(t, header.Get("OpenAI-Project"))
		require.Empty(t, header.Get("X-Internal-Token"))
	}
	require.Empty(t, headers[0].Get("Authorization"), "a provider without a key sends none")
	require.Equal(t, "Bearer configured", headers[1].Get("Authorization"))
}

func TestClassifyAnthropicFailure(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("request-id", "req_1")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, `{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}`)
	}))
	defer upstream.Close()

	_, err := ListModels(WithSingleAttempt(t.Context()), ProviderConfig{Type: ProviderAnthropic, Endpoint: upstream.URL, APIKey: "bad"})
	failure := ClassifyFailure(err)
	require.Equal(t, FailureAuth, failure.Kind)
	require.Equal(t, http.StatusUnauthorized, failure.Status)
	require.Equal(t, "authentication_error", failure.Code)
}

func TestTextGenerationTimeoutGivesLocalModelsTimeToLoad(t *testing.T) {
	ollama, _ := LookupSpec(ProviderOllama)
	require.Equal(t, 5*time.Minute, textGenerationTimeout(ollama))

	openAI, _ := LookupSpec(ProviderOpenAI)
	require.Equal(t, 45*time.Second, textGenerationTimeout(openAI))
}
