package ai

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestEmbedOverOpenAI(t *testing.T) {
	var body map[string]any
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "/v1/embeddings", r.URL.Path)
		require.Equal(t, "Bearer key", r.Header.Get("Authorization"))
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		w.Header().Set("Content-Type", "application/json")
		// The list is not in input order; each item names its input.
		_, _ = io.WriteString(w, `{"object":"list","model":"m","usage":{"prompt_tokens":2,"total_tokens":2},"data":[
			{"object":"embedding","index":1,"embedding":[0,1]},
			{"object":"embedding","index":0,"embedding":[1,0]}]}`)
	}))
	defer upstream.Close()

	cfg := ProviderConfig{Type: ProviderOpenAICompatible, Endpoint: upstream.URL + "/v1", APIKey: "key"}
	embeddings, err := Embed(t.Context(), cfg, "m", []string{"first", "second"}, EmbeddingDocument)
	require.NoError(t, err)
	require.Equal(t, [][]float32{{1, 0}, {0, 1}}, embeddings)
	require.Equal(t, "m", body["model"])
	require.Equal(t, []any{"first", "second"}, body["input"])
	require.Equal(t, "float", body["encoding_format"])
}

func TestEmbedOverGemini(t *testing.T) {
	var body struct {
		Requests []struct {
			TaskType string `json:"taskType"`
			Content  struct {
				Parts []struct {
					Text string `json:"text"`
				} `json:"parts"`
			} `json:"content"`
		} `json:"requests"`
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "/v1beta/models/gemini-embedding-001:batchEmbedContents", r.URL.Path)
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"embeddings":[{"values":[0.5,0.5,0]}]}`)
	}))
	defer upstream.Close()

	cfg := ProviderConfig{Type: ProviderGemini, Endpoint: upstream.URL + "/v1beta", APIKey: "key"}
	embeddings, err := Embed(t.Context(), cfg, "models/gemini-embedding-001", []string{"dentist"}, EmbeddingQuery)
	require.NoError(t, err)
	require.Equal(t, [][]float32{{0.5, 0.5, 0}}, embeddings)
	require.Len(t, body.Requests, 1)
	require.Equal(t, "RETRIEVAL_QUERY", body.Requests[0].TaskType)
	require.Equal(t, "dentist", body.Requests[0].Content.Parts[0].Text)
}

func TestEmbedRejectsUnusableResponses(t *testing.T) {
	for name, response := range map[string]string{
		"missing":   `{"object":"list","data":[{"object":"embedding","index":0,"embedding":[1]}]}`,
		"negative":  `{"data":[{"index":-1,"embedding":[1]},{"index":0,"embedding":[2]}]}`,
		"too large": `{"data":[{"index":0,"embedding":[1]},{"index":2,"embedding":[2]}]}`,
		"repeated":  `{"object":"list","data":[{"object":"embedding","index":0,"embedding":[1]},{"object":"embedding","index":0,"embedding":[1]}]}`,
		"empty":     `{"object":"list","data":[{"object":"embedding","index":0,"embedding":[]},{"object":"embedding","index":1,"embedding":[]}]}`,
		"different": `{"object":"list","data":[{"object":"embedding","index":0,"embedding":[1]},{"object":"embedding","index":1,"embedding":[1,2]}]}`,
	} {
		t.Run(name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, response)
			}))
			defer upstream.Close()
			cfg := ProviderConfig{Type: ProviderOpenAICompatible, Endpoint: upstream.URL, APIKey: "key"}
			_, err := Embed(t.Context(), cfg, "m", []string{"a", "b"}, EmbeddingDocument)
			require.ErrorIs(t, err, ErrUnusableResponse)
		})
	}
}

func TestEmbedRefusesTypesWithoutEmbeddings(t *testing.T) {
	_, err := Embed(t.Context(), ProviderConfig{Type: ProviderAnthropic, Endpoint: "https://example.com", APIKey: "key"}, "m", []string{"a"}, EmbeddingDocument)
	require.ErrorIs(t, err, ErrCapabilityUnsupported)
}

func TestCompatibleEmbeddingQuotedNumbers(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Input []string }
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		require.Equal(t, []string{"query"}, body.Input)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[{"index":"0","embedding":["1.25",-0.5]}]}`)
	}))
	defer upstream.Close()
	cfg := ProviderConfig{Type: ProviderOpenAICompatible, Endpoint: upstream.URL}
	vectors, err := Embed(t.Context(), cfg, "m", []string{"query"}, EmbeddingQuery)
	require.NoError(t, err)
	require.Equal(t, [][]float32{{1.25, -0.5}}, vectors)
}
