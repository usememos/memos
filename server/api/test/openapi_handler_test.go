package test

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"
	"gopkg.in/yaml.v3"

	memosproto "github.com/usememos/memos/proto"
	storepb "github.com/usememos/memos/proto/gen/store"
)

func TestOpenAPIDocument(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()
	// The document holds no instance data, so a private instance serves it too.
	require.NoError(t, ts.SetInstanceAccessMode(ctx, storepb.InstanceAccessMode_INSTANCE_ACCESS_MODE_PRIVATE))

	request := func(t *testing.T, version, method string, header http.Header) *httptest.ResponseRecorder {
		t.Helper()
		ts.Profile.Version = version
		handler, err := ts.Service.NewHandler(ctx)
		require.NoError(t, err)
		req := httptest.NewRequest(method, "/api/openapi.json", nil)
		maps.Copy(req.Header, header)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	current := request(t, "26.12.1", http.MethodGet, nil)
	etag := current.Header().Get("ETag")
	require.NotEmpty(t, etag)

	t.Run("serves the generated contract with the running version", func(t *testing.T) {
		require.Equal(t, http.StatusOK, current.Code)
		require.Equal(t, "application/json", current.Header().Get("Content-Type"))
		require.Equal(t, "no-cache", current.Header().Get("Cache-Control"))

		var served map[string]any
		require.NoError(t, json.Unmarshal(current.Body.Bytes(), &served))
		info, ok := served["info"].(map[string]any)
		require.True(t, ok)
		require.Equal(t, "Memos API", info["title"])
		require.Equal(t, "26.12.1", info["version"])
		require.NotEmpty(t, info["description"])

		// Everything but the info block is the generated document, unchanged.
		var generated map[string]any
		require.NoError(t, yaml.Unmarshal(memosproto.OpenAPIYAML(), &generated))
		delete(generated, "info")
		delete(served, "info")
		want, err := json.Marshal(generated)
		require.NoError(t, err)
		got, err := json.Marshal(served)
		require.NoError(t, err)
		require.JSONEq(t, string(want), string(got))
	})

	t.Run("answers an unchanged document with 304", func(t *testing.T) {
		rec := request(t, "26.12.1", http.MethodGet, http.Header{"If-None-Match": {etag}})
		require.Equal(t, http.StatusNotModified, rec.Code)
		require.Empty(t, rec.Body.Bytes())
	})

	t.Run("sends the document again after an upgrade", func(t *testing.T) {
		rec := request(t, "26.12.2", http.MethodGet, http.Header{"If-None-Match": {etag}})
		require.Equal(t, http.StatusOK, rec.Code)
		require.NotEqual(t, etag, rec.Header().Get("ETag"))
	})

	t.Run("answers HEAD without a body", func(t *testing.T) {
		rec := request(t, "26.12.1", http.MethodHead, nil)
		require.Equal(t, http.StatusOK, rec.Code)
		require.Equal(t, etag, rec.Header().Get("ETag"))
		require.Empty(t, rec.Body.Bytes())
	})

	t.Run("refuses other methods", func(t *testing.T) {
		rec := request(t, "26.12.1", http.MethodPost, nil)
		require.Equal(t, http.StatusNotFound, rec.Code)
	})
}
