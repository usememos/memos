package ai

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestOpenAICompatibleModelList(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		assert.Equal(t, http.MethodGet, r.Method)
		assert.Equal(t, "/gateway/v1/models", r.RequestURI)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[{"id":"z"},{"id":42},{"id":"42"}],"has_more":true,"last_id":"z"}`)
	}))
	defer upstream.Close()
	models, err := ListModels(t.Context(), ProviderConfig{Type: ProviderOpenAICompatible, Endpoint: upstream.URL + "/gateway/v1/"})
	require.NoError(t, err)
	require.Equal(t, []string{"42", "z"}, models)
	require.EqualValues(t, 1, calls.Load())
}

func TestAnthropicModelPages(t *testing.T) {
	t.Setenv("ANTHROPIC_API_KEY", "env-key")
	t.Setenv("ANTHROPIC_AUTH_TOKEN", "env-token")
	t.Setenv("ANTHROPIC_CUSTOM_HEADERS", "X-Internal: secret")
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, http.MethodGet, r.Method)
		require.Equal(t, "/proxy/v1/models", r.URL.Path)
		require.Equal(t, "1000", r.URL.Query().Get("limit"))
		require.Equal(t, "2026-10-21", r.Header.Get("anthropic-version"))
		for _, header := range []string{"Authorization", "X-Api-Key", "X-Internal"} {
			require.NotContains(t, r.Header, header)
		}
		w.Header().Set("Content-Type", "application/vnd.api+json; charset=utf-8")
		if calls.Add(1) == 1 {
			require.False(t, r.URL.Query().Has("after_id"))
			_, _ = io.WriteString(w, `{"data":[{"id":"z"},{"id":42}],"last_id":"a+/x"}`)
			return
		}
		require.Equal(t, "a+/x", r.URL.Query().Get("after_id"))
		_, _ = io.WriteString(w, `{"data":[{"id":"a"},{"id":"z"}],"last_id":"b","has_more":false}`)
	}))
	defer upstream.Close()
	models, err := ListModels(WithSingleAttempt(t.Context()), ProviderConfig{Type: ProviderAnthropicCompatible, Endpoint: upstream.URL + "/proxy/"})
	require.NoError(t, err)
	require.Equal(t, []string{"42", "a", "z"}, models)
	require.EqualValues(t, 2, calls.Load())
}

func TestModelListResponses(t *testing.T) {
	for _, tc := range []struct {
		name     string
		provider ProviderType
		status   int
		body     string
		want     Failure
	}{
		{"openai missing list", ProviderOpenAICompatible, 200, `{"data":null}`, Failure{Kind: FailureResponse, Detail: "missing model list: unusable provider response"}},
		{"anthropic missing list", ProviderAnthropicCompatible, 200, `{}`, Failure{}},
		{"openai string error", ProviderOpenAICompatible, 403, `{"error":"private"}`, Failure{Kind: FailureResponse}},
		{"anthropic string error", ProviderAnthropicCompatible, 403, `{"error":"private"}`, Failure{Kind: FailureAuth, Status: 403, RequestID: "anth"}},
		{"numeric type", ProviderAnthropic, 400, `{"error":{"type":100}}`, Failure{Kind: FailureRejected, Status: 400, Code: "100", RequestID: "anth"}},
		{"numeric code", ProviderOpenAI, 429, `{"error":{"code":429,"message":"private"}}`, Failure{Kind: FailureRateLimited, Status: 429, Code: "429", RequestID: "open"}},
		{"empty body", ProviderOpenAI, 500, "", Failure{Kind: FailureServer, Status: 500, RequestID: "open"}},
		{"anthropic quota", ProviderAnthropic, 400, `{"error":{"type":"billing_error","message":"private"}}`, Failure{Kind: FailureQuota, Status: 400, Code: "billing_error", RequestID: "anth"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("request-id", "anth")
				w.Header().Set("x-request-id", "open")
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer upstream.Close()
			models, err := ListModels(WithSingleAttempt(t.Context()), ProviderConfig{Type: tc.provider, Endpoint: upstream.URL, APIKey: "key"})
			if tc.want.Kind == "" {
				require.NoError(t, err)
				require.Empty(t, models)
				return
			}
			require.Error(t, err)
			require.Equal(t, tc.want, ClassifyFailure(err))
		})
	}
}

func TestProviderRetries(t *testing.T) {
	for _, tc := range []struct {
		name     string
		provider ProviderType
		status   int
		override string
		attempts int32
	}{
		{"rate limit", ProviderOpenAI, 429, "", 3},
		{"upstream opts out", ProviderAnthropic, 503, "false", 1},
		{"upstream opts in", ProviderAnthropic, 400, "true", 3},
		{"conflict", ProviderOpenAI, 409, "", 3},
		{"request timeout", ProviderAnthropic, 408, "", 3},
		{"forbidden", ProviderOpenAICompatible, 403, "", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				calls.Add(1)
				w.Header().Set("x-should-retry", tc.override)
				w.Header().Set("Retry-After-Ms", "1")
				w.Header().Set("Retry-After", "120")
				w.WriteHeader(tc.status)
			}))
			defer upstream.Close()
			ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
			defer cancel()
			_, err := ListModels(ctx, ProviderConfig{Type: tc.provider, Endpoint: upstream.URL, APIKey: "key"})
			require.Error(t, err)
			require.Equal(t, tc.status, ClassifyFailure(err).Status)
			require.Equal(t, tc.attempts, calls.Load())
		})
	}
}

func TestProviderDroppedBody(t *testing.T) {
	for _, provider := range []ProviderType{ProviderOpenAI, ProviderAnthropic} {
		t.Run(string(provider), func(t *testing.T) {
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if calls.Add(1) == 1 {
					w.Header().Set("Retry-After-Ms", "1")
					w.Header().Set("Content-Length", "100")
				}
				_, _ = io.WriteString(w, `{"data":[]}`)
			}))
			defer upstream.Close()
			_, err := ListModels(t.Context(), ProviderConfig{Type: provider, Endpoint: upstream.URL, APIKey: "key"})
			if provider == ProviderAnthropic {
				require.NoError(t, err)
				require.EqualValues(t, 2, calls.Load())
			} else {
				require.ErrorIs(t, err, io.ErrUnexpectedEOF)
				require.EqualValues(t, 1, calls.Load())
			}
		})
	}
}

func TestProviderRetryWait(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.Header().Set("Retry-After", "121")
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer server.Close()
	// OpenAI refuses excessive delays. Anthropic waits until the caller cancels.
	for _, provider := range []ProviderType{ProviderOpenAI, ProviderAnthropic} {
		t.Run(string(provider), func(t *testing.T) {
			calls.Store(0)
			ctx, cancel := context.WithTimeout(t.Context(), time.Second)
			defer cancel()
			_, err := ListModels(ctx, ProviderConfig{Type: provider, Endpoint: server.URL, APIKey: "key"})
			require.EqualValues(t, 1, calls.Load())
			if provider == ProviderOpenAI {
				require.Equal(t, FailureRateLimited, ClassifyFailure(err).Kind)
			} else {
				require.ErrorIs(t, err, context.DeadlineExceeded)
			}
		})
	}
}
