package server

import (
	"bytes"
	"context"
	"encoding/json"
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

// A tool calls the one API route it is declared for. The gateway decodes an
// escaped slash before it matches a route, so a path argument with more than
// one segment would be matched against a longer route that is not a tool.
func TestMCPToolPathArgumentsStayOnTheToolRoute(t *testing.T) {
	ctx := context.Background()
	stores := teststore.NewTestingStore(ctx, t)
	s, err := NewServer(ctx, &profile.Profile{Data: t.TempDir()}, stores)
	require.NoError(t, err)
	t.Cleanup(func() { s.apiService.CloseUploads(); s.apiService.SSEHub.Close() })
	user, err := stores.CreateUser(ctx, &store.User{Username: "route-owner", Role: store.RoleUser})
	require.NoError(t, err)
	token, _, err := auth.GenerateAccessTokenV2(user.ID, user.Username, string(user.Role), string(user.RowStatus), user.PasswordHash, []byte(s.Secret))
	require.NoError(t, err)

	call := func(method, path, body string) (int, string) {
		t.Helper()
		request := httptest.NewRequest(method, path, strings.NewReader(body))
		request.Header.Set("Authorization", "Bearer "+token)
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Accept", "application/json, text/event-stream")
		recorder := httptest.NewRecorder()
		s.handler.ServeHTTP(recorder, request)
		return recorder.Code, recorder.Body.String()
	}
	rpc := func(id int, method string, params map[string]any) map[string]any {
		t.Helper()
		payload, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
		require.NoError(t, err)
		status, body := call(http.MethodPost, "/mcp", string(payload))
		require.Equal(t, http.StatusOK, status, body)
		var response map[string]any
		require.NoError(t, json.NewDecoder(bytes.NewReader([]byte(body))).Decode(&response), body)
		return response
	}
	tool := func(id int, name string, arguments map[string]any) (bool, string) {
		t.Helper()
		response := rpc(id, "tools/call", map[string]any{"name": name, "arguments": arguments})
		result, ok := response["result"].(map[string]any)
		require.True(t, ok, response)
		text, err := json.Marshal(result["content"])
		require.NoError(t, err)
		isError, ok := result["isError"].(bool)
		return ok && isError, string(text)
	}

	status, body := call(http.MethodPost, "/api/memos?memoId=routed", `{"content":"hello"}`)
	require.Equal(t, http.StatusOK, status, body)
	status, body = call(http.MethodPost, "/api/memos/routed/shares", `{}`)
	require.Equal(t, http.StatusOK, status, body)
	var share struct {
		Name string `json:"name"`
	}
	require.NoError(t, json.Unmarshal([]byte(body), &share))
	require.True(t, strings.HasPrefix(share.Name, "memos/routed/shares/"), share.Name)

	initialized := rpc(1, "initialize", map[string]any{
		"protocolVersion": "2025-06-18",
		"capabilities":    map[string]any{},
		"clientInfo":      map[string]any{"name": "memos-test", "version": "1.0.0"},
	})
	require.NotNil(t, initialized["result"], initialized)

	isError, text := tool(2, "memo_get_memo", map[string]any{"memo": "memos/routed"})
	require.False(t, isError, text)
	require.Contains(t, text, "hello")

	// Listing shares and deleting a share are API routes, not tools.
	isError, text = tool(3, "memo_get_memo", map[string]any{"memo": "routed/shares"})
	require.True(t, isError, text)
	require.NotContains(t, text, "memoShares")

	isError, text = tool(4, "memo_delete_memo", map[string]any{"memo": strings.TrimPrefix(share.Name, "memos/")})
	require.True(t, isError, text)

	status, body = call(http.MethodGet, "/api/memos/routed/shares", "")
	require.Equal(t, http.StatusOK, status, body)
	require.Contains(t, body, share.Name, "the share must still exist")
	status, body = call(http.MethodGet, "/api/memos/routed", "")
	require.Equal(t, http.StatusOK, status, body)
}
