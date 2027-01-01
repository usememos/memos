package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/internal/profile"
	"github.com/usememos/memos/server/auth"
	"github.com/usememos/memos/store"
	teststore "github.com/usememos/memos/store/test"
)

// The REST API and the MCP tool share the Memo OpenAPI schema. These cases
// pin the CreateMemo request validation to that schema instead of letting the
// gateway silently drop an unknown visibility or an omitted content field.
func TestRESTCreateMemoValidatesRequiredContentAndVisibility(t *testing.T) {
	ctx := context.Background()
	stores := teststore.NewTestingStore(ctx, t)
	s, err := NewServer(ctx, &profile.Profile{Data: t.TempDir()}, stores)
	require.NoError(t, err)
	t.Cleanup(func() { s.Shutdown(context.Background()) })
	user, err := stores.CreateUser(ctx, &store.User{Username: "rest-owner", Role: store.RoleUser})
	require.NoError(t, err)
	token, _, err := auth.GenerateAccessTokenV2(user.ID, user.Username, string(user.Role), string(user.RowStatus), user.PasswordHash, []byte(s.Secret))
	require.NoError(t, err)

	post := func(body string) (int, string) {
		t.Helper()
		request := httptest.NewRequest(http.MethodPost, "/api/memos", strings.NewReader(body))
		request.Header.Set("Authorization", "Bearer "+token)
		request.Header.Set("Content-Type", "application/json")
		recorder := httptest.NewRecorder()
		s.handler.ServeHTTP(recorder, request)
		return recorder.Code, recorder.Body.String()
	}

	status, body := post(`{"visibility":"PRIVATE","state":"NORMAL"}`)
	require.Equal(t, http.StatusBadRequest, status, body)
	require.Contains(t, body, "content")

	status, body = post(`{"content":"x","visibility":"EVERYONE","state":"NORMAL"}`)
	require.Equal(t, http.StatusBadRequest, status, body)
	require.Contains(t, body, "visibility")

	status, body = post(`{"content":"x","Visibility":"PUBLIC","state":"NORMAL"}`)
	require.Equal(t, http.StatusBadRequest, status, body)
	require.Contains(t, body, "visibility")

	status, body = post(`{"content":null,"visibility":"PRIVATE"}`)
	require.Equal(t, http.StatusBadRequest, status, body)
	require.Contains(t, body, "content")

	status, body = post(`{"content":42,"visibility":"PRIVATE"}`)
	require.Equal(t, http.StatusBadRequest, status, body)
	require.Contains(t, body, "content")

	status, body = post(`{"visibility":"EVERYONE"} {"content":"x"}`)
	require.Equal(t, http.StatusBadRequest, status, body)

	// A malformed first object is still rejected by the gateway.
	status, body = post(`{"content":`)
	require.Equal(t, http.StatusBadRequest, status, body)

	status, body = post(`{"content":"x"} trailing`)
	require.Equal(t, http.StatusBadRequest, status, body)

	// A missing visibility still defaults to PRIVATE, and a valid enum value is
	// accepted, matching the documented CreateMemo behavior.
	status, body = post(`{"content":"default visibility"}`)
	require.Equal(t, http.StatusOK, status, body)
	require.Contains(t, body, `"PRIVATE"`)

	status, body = post(`{"content":"public memo","visibility":"PUBLIC"}`)
	require.Equal(t, http.StatusOK, status, body)
	require.Contains(t, body, `"PUBLIC"`)
}
