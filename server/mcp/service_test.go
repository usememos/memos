package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	sdkmcp "github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/internal/clientip"
	"github.com/usememos/memos/internal/httphandler"
	"github.com/usememos/memos/internal/profile"
	memosproto "github.com/usememos/memos/proto"
)

func TestIsAllowedMCPOrigin(t *testing.T) {
	profile := &profile.Profile{InstanceURL: "https://memos.example.com/app"}

	tests := []struct {
		name   string
		host   string
		origin string
		want   bool
	}{
		{name: "empty origin", host: "localhost:5230", origin: "", want: true},
		{name: "same http host", host: "localhost:5230", origin: "http://localhost:5230", want: true},
		{name: "same https host", host: "memos.example.com", origin: "https://memos.example.com", want: true},
		{name: "configured instance URL origin", host: "127.0.0.1:5230", origin: "https://memos.example.com", want: true},
		{name: "configured instance URL ignores path", host: "127.0.0.1:5230", origin: "https://memos.example.com", want: true},
		{name: "configured instance URL rejects scheme downgrade on same host", host: "memos.example.com", origin: "http://memos.example.com", want: false},
		{name: "configured instance URL rejects scheme downgrade behind proxy", host: "127.0.0.1:5230", origin: "http://memos.example.com", want: false},
		{name: "non-http javascript scheme rejected", host: "localhost:5230", origin: "javascript://localhost:5230", want: false},
		{name: "non-http ftp scheme rejected", host: "localhost:5230", origin: "ftp://localhost:5230", want: false},
		{name: "origin with userinfo rejected", host: "localhost:5230", origin: "https://attacker@localhost:5230", want: false},
		{name: "origin with path rejected", host: "localhost:5230", origin: "https://localhost:5230/evil", want: false},
		{name: "origin with query rejected", host: "localhost:5230", origin: "https://localhost:5230?q=1", want: false},
		{name: "origin with empty query rejected", host: "localhost:5230", origin: "https://localhost:5230?", want: false},
		{name: "origin with fragment rejected", host: "localhost:5230", origin: "https://localhost:5230#frag", want: false},
		{name: "origin with empty fragment rejected", host: "localhost:5230", origin: "https://localhost:5230#", want: false},
		{name: "instance origin with path rejected", host: "127.0.0.1:5230", origin: "https://memos.example.com/app", want: false},
		{name: "different host", host: "localhost:5230", origin: "https://evil.example.com", want: false},
		{name: "invalid origin", host: "localhost:5230", origin: "not a url", want: false},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			require.Equal(t, test.want, isAllowedMCPOrigin(test.host, test.origin, profile))
		})
	}
}

func TestNewMCPServiceRegistersCuratedTools(t *testing.T) {
	mux := http.NewServeMux()

	service, err := NewMCPService(&profile.Profile{Version: "test-version"}, mux)
	require.NoError(t, err)
	require.NotNil(t, service.handler)
	require.Len(t, service.operationsByTool, len(curatedOperationIDs))

	operation := service.operationsByTool["memo_list_memos"]
	require.NotNil(t, operation)
	require.Equal(t, "MemoService_ListMemos", operation.OperationID)
	require.Equal(t, "GET", operation.Method)
	require.Equal(t, "/api/memos", operation.Path)
}

func TestNewMCPServiceUsesEmbeddedOpenAPISpec(t *testing.T) {
	t.Chdir(t.TempDir())

	service, err := NewMCPService(&profile.Profile{Version: "test-version"}, http.NewServeMux())
	require.NoError(t, err)
	require.NotNil(t, service.handler)
	require.Len(t, service.operationsByTool, len(curatedOperationIDs))
}

func TestEmbeddedOpenAPISpecMatchesGeneratedFile(t *testing.T) {
	generated, err := os.ReadFile("../../proto/gen/openapi.yaml")
	require.NoError(t, err)
	require.Equal(t, generated, memosproto.OpenAPIYAML())
}

func TestMCPToolHandlerForwardsArgumentsAndAuthorization(t *testing.T) {
	mux := http.NewServeMux()
	mux.Handle("GET /api/memos", httphandler.Func(func(w http.ResponseWriter, r *http.Request) error {
		require.Equal(t, "Bearer token", r.Header.Get("Authorization"))
		require.Equal(t, "7", r.URL.Query().Get("pageSize"))
		return httphandler.JSON(w, http.StatusOK, map[string]any{
			"memos": []any{map[string]any{"name": "memos/test"}},
		})
	}))

	operation := &registeredOperation{
		Operation: &openAPIOperation{
			Method:     "GET",
			Path:       "/api/memos",
			Parameters: []openAPIParameter{{Name: "pageSize", In: "query", Schema: jsonSchema{"type": "integer"}}},
		},
	}
	handler := newMCPToolHandler(newAPIAdapter(mux), operation)
	arguments, err := json.Marshal(map[string]any{"pageSize": 7})
	require.NoError(t, err)

	result, err := handler(context.Background(), &sdkmcp.CallToolRequest{
		Params: &sdkmcp.CallToolParamsRaw{
			Name:      "memo_list_memos",
			Arguments: arguments,
		},
		Extra: &sdkmcp.RequestExtra{
			Header: http.Header{"Authorization": []string{"Bearer token"}},
		},
	})
	require.NoError(t, err)
	require.False(t, result.IsError)
	require.Equal(t, map[string]any{
		"memos": []any{map[string]any{"name": "memos/test"}},
	}, result.StructuredContent)
}

// TestMCPToolCallForwardsClientAddress covers the in-process hop: the /mcp
// request resolves the caller (behind a trusted proxy or not), and the API
// handler that serves the tool call must see that same address, not the
// httptest placeholder peer (192.0.2.1) that the adapter's synthetic request
// would otherwise carry into the client-address middleware. It must also not
// re-open header trust: a forwarding header from an untrusted peer stays
// ignored on the second pass.
func TestMCPToolCallForwardsClientAddress(t *testing.T) {
	tests := []struct {
		name         string
		remoteAddr   string
		forwardedFor string
		expectedIP   string
	}{
		{
			name:         "trusted loopback proxy forwards the client",
			remoteAddr:   "127.0.0.1:5555",
			forwardedFor: "203.0.113.9",
			expectedIP:   "203.0.113.9",
		},
		{
			name:       "direct public peer",
			remoteAddr: "203.0.113.9:4242",
			expectedIP: "203.0.113.9",
		},
		{
			name:         "forwarding header from an untrusted peer is ignored",
			remoteAddr:   "203.0.113.9:4242",
			forwardedFor: "198.51.100.1",
			expectedIP:   "203.0.113.9",
		},
		{
			name:         "IPv6 client behind a trusted proxy",
			remoteAddr:   "[::1]:5555",
			forwardedFor: "2001:db8::9",
			expectedIP:   "2001:db8::9",
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			mux := http.NewServeMux()
			resolver, err := clientip.ParseTrustedProxies(nil)
			require.NoError(t, err)
			handler := clientip.Middleware(resolver)(mux)

			seen := ""
			mux.Handle("GET /api/memos", httphandler.Func(func(w http.ResponseWriter, r *http.Request) error {
				seen = clientip.FromContext(r.Context())
				return httphandler.JSON(w, http.StatusOK, map[string]any{"memos": []any{}})
			}))
			service, err := NewMCPService(&profile.Profile{Version: "test-version"}, handler)
			require.NoError(t, err)
			service.RegisterRoutes(mux)
			initializeMCP(t, handler)

			payload, err := json.Marshal(map[string]any{
				"jsonrpc": "2.0",
				"id":      2,
				"method":  "tools/call",
				"params":  map[string]any{"name": "memo_list_memos", "arguments": map[string]any{}},
			})
			require.NoError(t, err)
			request := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewReader(payload))
			request.RemoteAddr = test.remoteAddr
			if test.forwardedFor != "" {
				request.Header.Set("X-Forwarded-For", test.forwardedFor)
			}
			request.Header.Set("Content-Type", "application/json")
			request.Header.Set("Accept", "application/json, text/event-stream")
			recorder := httptest.NewRecorder()
			handler.ServeHTTP(recorder, request)
			require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
			require.Equal(t, test.expectedIP, seen)
		})
	}
}

// TestMCPToolCallBindsSpaceResourcesFromPath drives the space tools through the
// adapter: canonical and nested resource names collapse to path segments, the
// custom-method suffixes (":accept", ":decline") survive substitution, the
// path-bound fields removed from the schemas never reappear in the body, and
// the invitation responses need no body at all.
func TestMCPToolCallBindsSpaceResourcesFromPath(t *testing.T) {
	tests := []struct {
		name       string
		toolName   string
		arguments  map[string]any
		method     string
		path       string
		body       map[string]any
		response   map[string]any
		structured map[string]any
	}{
		{
			name:     "accept invitation without body",
			toolName: "space_accept_space_invitation",
			arguments: map[string]any{
				"space":      "spaces/team",
				"invitation": "spaces/team/invitations/sam",
			},
			method:     http.MethodPost,
			path:       "/api/spaces/team/invitations/sam:accept",
			body:       map[string]any{},
			response:   map[string]any{"name": "spaces/team/members/sam", "role": "USER"},
			structured: map[string]any{"name": "spaces/team/members/sam", "role": "USER"},
		},
		{
			name:     "decline invitation with explicit empty body",
			toolName: "space_decline_space_invitation",
			arguments: map[string]any{
				"space":      "team",
				"invitation": "sam",
				"body":       map[string]any{},
			},
			method:     http.MethodPost,
			path:       "/api/spaces/team/invitations/sam:decline",
			body:       map[string]any{},
			response:   map[string]any{},
			structured: map[string]any{},
		},
		{
			name:     "update member role without update mask",
			toolName: "space_update_space_member",
			arguments: map[string]any{
				"space":  "spaces/team",
				"member": "spaces/team/members/sam",
				"body":   map[string]any{"role": "ADMIN"},
			},
			method:     http.MethodPatch,
			path:       "/api/spaces/team/members/sam",
			body:       map[string]any{"role": "ADMIN"},
			response:   map[string]any{"name": "spaces/team/members/sam", "role": "ADMIN"},
			structured: map[string]any{"name": "spaces/team/members/sam", "role": "ADMIN"},
		},
		{
			name:     "partial space update without update mask",
			toolName: "space_update_space",
			arguments: map[string]any{
				"space": "team",
				"body":  map[string]any{"description": "renamed"},
			},
			method:     http.MethodPatch,
			path:       "/api/spaces/team",
			body:       map[string]any{"description": "renamed"},
			response:   map[string]any{"name": "spaces/team", "title": "Team", "description": "renamed"},
			structured: map[string]any{"name": "spaces/team", "title": "Team", "description": "renamed"},
		},
		{
			name:     "create invitation binds the parent space",
			toolName: "space_create_space_invitation",
			arguments: map[string]any{
				"space": "spaces/team",
				"body":  map[string]any{"invitee": "users/sam", "role": "USER"},
			},
			method:     http.MethodPost,
			path:       "/api/spaces/team/invitations",
			body:       map[string]any{"invitee": "users/sam", "role": "USER"},
			response:   map[string]any{"name": "spaces/team/invitations/sam"},
			structured: map[string]any{"name": "spaces/team/invitations/sam"},
		},
		{
			name:     "delete member from nested name",
			toolName: "space_delete_space_member",
			arguments: map[string]any{
				"space":  "spaces/team",
				"member": "spaces/team/members/sam",
			},
			method:     http.MethodDelete,
			path:       "/api/spaces/team/members/sam",
			response:   map[string]any{},
			structured: map[string]any{},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			mux := http.NewServeMux()
			routeHits := 0
			mux.Handle("/api/spaces/{rest...}", httphandler.Func(func(w http.ResponseWriter, r *http.Request) error {
				routeHits++
				require.Equal(t, test.method, r.Method)
				require.Equal(t, test.path, r.URL.Path)
				require.Empty(t, r.URL.Query().Get("updateMask"))
				if test.body != nil {
					body := map[string]any{}
					require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
					require.Equal(t, test.body, body)
					require.NotContains(t, body, "name")
					require.NotContains(t, body, "user")
				} else {
					require.Empty(t, r.Header.Get("Content-Type"))
				}
				return httphandler.JSON(w, http.StatusOK, test.response)
			}))

			service, err := NewMCPService(&profile.Profile{Version: "test-version"}, mux)
			require.NoError(t, err)
			service.RegisterRoutes(mux)

			initializeMCP(t, mux)
			response := postMCP(t, mux, map[string]any{
				"jsonrpc": "2.0",
				"id":      2,
				"method":  "tools/call",
				"params": map[string]any{
					"name":      test.toolName,
					"arguments": test.arguments,
				},
			})

			result, ok := response["result"].(map[string]any)
			require.True(t, ok)
			require.NotEqual(t, true, result["isError"], result)
			require.Equal(t, test.structured, result["structuredContent"])
			require.Equal(t, 1, routeHits)
		})
	}
}

func TestMCPProtocolListsCuratedToolsOnly(t *testing.T) {
	mux := http.NewServeMux()

	service, err := NewMCPService(&profile.Profile{Version: "test-version"}, mux)
	require.NoError(t, err)
	service.RegisterRoutes(mux)

	initializeMCP(t, mux)
	response := postMCP(t, mux, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/list",
	})

	result, ok := response["result"].(map[string]any)
	require.True(t, ok)
	tools, ok := result["tools"].([]any)
	require.True(t, ok)
	require.Len(t, tools, len(curatedOperationIDs))

	names := map[string]struct{}{}
	for _, rawTool := range tools {
		tool, ok := rawTool.(map[string]any)
		require.True(t, ok)
		name, ok := tool["name"].(string)
		require.True(t, ok)
		names[name] = struct{}{}
		require.Contains(t, tool, "inputSchema")
		require.Contains(t, tool, "outputSchema")
	}
	require.Contains(t, names, "memo_list_memos")
	require.Contains(t, names, "memo_create_memo")
	require.NotContains(t, names, "auth_sign_in")
	require.NotContains(t, names, "user_create_user")
}

func TestMCPToolCallReturnsObjectStructuredContent(t *testing.T) {
	mux := http.NewServeMux()
	mux.Handle("GET /api/memos", httphandler.Func(func(w http.ResponseWriter, _ *http.Request) error {
		return httphandler.JSON(w, http.StatusOK, map[string]any{
			"memos": []any{map[string]any{"name": "memos/abc123"}},
		})
	}))

	service, err := NewMCPService(&profile.Profile{Version: "test-version"}, mux)
	require.NoError(t, err)
	service.RegisterRoutes(mux)

	initializeMCP(t, mux)
	response := postMCP(t, mux, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "memo_list_memos",
			"arguments": map[string]any{
				"pageSize": 1,
			},
		},
	})

	result, ok := response["result"].(map[string]any)
	require.True(t, ok)
	require.Equal(t, map[string]any{
		"memos": []any{map[string]any{"name": "memos/abc123"}},
	}, result["structuredContent"])
}

func TestMCPToolCallClearsFieldNamedInUpdateMask(t *testing.T) {
	type update struct {
		mask string
		body map[string]any
	}
	for _, test := range []struct {
		toolName string
		key      string
		resource string
		optional string
		required string
	}{
		{"memo_update_memo", "memo", "memos/abc123", "location", "content"},
		{"space_update_space", "space", "spaces/team", "icon", "title"},
	} {
		t.Run(test.toolName, func(t *testing.T) {
			mux := http.NewServeMux()
			var updates []update
			mux.Handle("PATCH /api/"+test.resource, httphandler.Func(func(w http.ResponseWriter, r *http.Request) error {
				body := map[string]any{}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					return err
				}
				updates = append(updates, update{r.URL.Query().Get("updateMask"), body})
				return httphandler.JSON(w, http.StatusOK, map[string]any{"name": test.resource})
			}))

			service, err := NewMCPService(&profile.Profile{Version: "test-version"}, mux)
			require.NoError(t, err)
			service.RegisterRoutes(mux)
			initializeMCP(t, mux)

			call := func(arguments map[string]any) map[string]any {
				arguments[test.key] = test.resource
				response := postMCP(t, mux, map[string]any{
					"jsonrpc": "2.0",
					"id":      2,
					"method":  "tools/call",
					"params":  map[string]any{"name": test.toolName, "arguments": arguments},
				})
				result, ok := response["result"].(map[string]any)
				require.True(t, ok)
				return result
			}

			result := call(map[string]any{"updateMask": test.optional, "body": map[string]any{}})
			require.NotEqual(t, true, result["isError"], result["content"])
			require.Equal(t, []update{{test.optional, map[string]any{}}}, updates)

			// The API is not called when there is nothing to change, or when a
			// required field would be cleared.
			updates = nil
			for _, arguments := range []map[string]any{
				{"body": map[string]any{}},
				{"updateMask": test.required, "body": map[string]any{}},
				{"updateMask": test.optional + "," + test.required, "body": map[string]any{}},
			} {
				require.Equal(t, true, call(arguments)["isError"], arguments)
				require.Empty(t, updates, arguments)
			}

			// An explicit empty value is still passed on.
			explicit := map[string]any{test.required: ""}
			call(map[string]any{"updateMask": test.required, "body": explicit})
			require.Equal(t, []update{{test.required, explicit}}, updates)
		})
	}
}

func TestMCPToolCallAllowsGatewayToInferMemoUpdateMask(t *testing.T) {
	mux := http.NewServeMux()
	routeHits := 0
	mux.Handle("PATCH /api/memos/{memo}", httphandler.Func(func(w http.ResponseWriter, r *http.Request) error {
		routeHits++
		require.Equal(t, "abc123", r.PathValue("memo"))
		require.Empty(t, r.URL.Query().Get("updateMask"))

		body := map[string]any{}
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		require.Equal(t, map[string]any{"content": "updated"}, body)
		return httphandler.JSON(w, http.StatusOK, map[string]any{
			"name":    "memos/abc123",
			"content": "updated",
		})
	}))

	service, err := NewMCPService(&profile.Profile{Version: "test-version"}, mux)
	require.NoError(t, err)
	service.RegisterRoutes(mux)

	initializeMCP(t, mux)
	response := postMCP(t, mux, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "memo_update_memo",
			"arguments": map[string]any{
				"memo": "memos/abc123",
				"body": map[string]any{"content": "updated"},
			},
		},
	})

	result, ok := response["result"].(map[string]any)
	require.True(t, ok)
	require.NotEqual(t, true, result["isError"])
	require.Equal(t, map[string]any{
		"name":    "memos/abc123",
		"content": "updated",
	}, result["structuredContent"])
	require.Equal(t, 1, routeHits)
}

func TestMCPToolCallBindsMemoFromPathForBodyStarOperations(t *testing.T) {
	register := func(mux *http.ServeMux, method, path string, handler httphandler.Func) {
		mux.Handle(method+" "+strings.ReplaceAll(path, ":memo", "{memo}"), handler)
	}

	tests := []struct {
		name     string
		method   string
		path     string
		toolName string
		body     map[string]any
		response map[string]any
	}{
		{
			name:     "set attachments",
			method:   http.MethodPatch,
			path:     "/api/memos/:memo/attachments",
			toolName: "memo_set_memo_attachments",
			body:     map[string]any{"attachments": []any{}},
			response: map[string]any{},
		},
		{
			name:     "set relations",
			method:   http.MethodPatch,
			path:     "/api/memos/:memo/relations",
			toolName: "memo_set_memo_relations",
			body:     map[string]any{"relations": []any{}},
			response: map[string]any{},
		},
		{
			name:     "upsert reaction",
			method:   http.MethodPost,
			path:     "/api/memos/:memo/reactions",
			toolName: "memo_upsert_memo_reaction",
			body: map[string]any{
				"reaction": map[string]any{
					"reactionType": "👍",
				},
			},
			response: map[string]any{"reactionType": "👍"},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			mux := http.NewServeMux()
			routeHits := 0
			register(mux, test.method, test.path, func(w http.ResponseWriter, r *http.Request) error {
				routeHits++
				// The memo must be bound from the path, and the omitted "name"
				// property must not reappear in the forwarded body.
				require.Equal(t, "abc123", r.PathValue("memo"))
				body := map[string]any{}
				require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
				require.NotContains(t, body, "name")
				return httphandler.JSON(w, http.StatusOK, test.response)
			})

			service, err := NewMCPService(&profile.Profile{Version: "test-version"}, mux)
			require.NoError(t, err)
			service.RegisterRoutes(mux)

			initializeMCP(t, mux)
			response := postMCP(t, mux, map[string]any{
				"jsonrpc": "2.0",
				"id":      2,
				"method":  "tools/call",
				"params": map[string]any{
					"name": test.toolName,
					"arguments": map[string]any{
						"memo": "memos/abc123",
						"body": test.body,
					},
				},
			})

			result, ok := response["result"].(map[string]any)
			require.True(t, ok)
			require.NotEqual(t, true, result["isError"], result)
			require.Equal(t, 1, routeHits)
		})
	}
}

func TestMCPToolCallRejectsInvalidArguments(t *testing.T) {
	mux := http.NewServeMux()
	routeHits := 0
	mux.Handle("GET /api/memos", httphandler.Func(func(w http.ResponseWriter, _ *http.Request) error {
		routeHits++
		return httphandler.JSON(w, http.StatusOK, map[string]any{"memos": []any{}})
	}))
	mux.Handle("GET /api/memos/{memo}", httphandler.Func(func(w http.ResponseWriter, r *http.Request) error {
		routeHits++
		return httphandler.JSON(w, http.StatusOK, map[string]any{"name": r.PathValue("memo")})
	}))

	service, err := NewMCPService(&profile.Profile{Version: "test-version"}, mux)
	require.NoError(t, err)
	service.RegisterRoutes(mux)

	initializeMCP(t, mux)

	tests := []struct {
		name      string
		toolName  string
		arguments map[string]any
		wantError string
	}{
		{
			name:      "unknown argument",
			toolName:  "memo_list_memos",
			arguments: map[string]any{"unexpected": true},
			wantError: `unknown argument "unexpected"`,
		},
		{
			name:      "missing required argument",
			toolName:  "memo_get_memo",
			arguments: map[string]any{},
			wantError: `missing required argument "memo"`,
		},
		{
			name:      "wrong primitive type",
			toolName:  "memo_list_memos",
			arguments: map[string]any{"pageSize": "ten"},
			wantError: `argument "pageSize" must be integer`,
		},
	}

	for index, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			response := postMCP(t, mux, map[string]any{
				"jsonrpc": "2.0",
				"id":      index + 2,
				"method":  "tools/call",
				"params": map[string]any{
					"name":      test.toolName,
					"arguments": test.arguments,
				},
			})

			result, ok := response["result"].(map[string]any)
			require.True(t, ok)
			require.Equal(t, true, result["isError"])
			// Error results carry no structuredContent — it would fail
			// validation against the tool's declared outputSchema in strict
			// clients. The message travels in the text content instead.
			_, hasStructured := result["structuredContent"]
			require.False(t, hasStructured)
			content, ok := result["content"].([]any)
			require.True(t, ok)
			require.NotEmpty(t, content)
			textBlock, ok := content[0].(map[string]any)
			require.True(t, ok)
			require.Contains(t, textBlock["text"], test.wantError)
		})
	}
	require.Zero(t, routeHits)
}

// TestMCPLoopbackBehindReverseProxy verifies that a loopback-bound instance
// served under a non-loopback Host (the reverse-proxy deployment shape) is no
// longer rejected by the SDK's DNS-rebinding guard, while memos' own Origin
// allowlist still rejects disallowed origins.
func TestMCPLoopbackBehindReverseProxy(t *testing.T) {
	mux := http.NewServeMux()
	service, err := NewMCPService(&profile.Profile{Version: "test-version"}, mux)
	require.NoError(t, err)
	service.RegisterRoutes(mux)

	initialize, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params": map[string]any{
			"protocolVersion": "2025-06-18",
			"capabilities":    map[string]any{},
			"clientInfo":      map[string]any{"name": "memos-test", "version": "1.0.0"},
		},
	})
	require.NoError(t, err)

	// Simulate the proxied deployment: the connection terminates on a loopback
	// address, but the public Host header is a real domain.
	newRequest := func() *http.Request {
		request := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewReader(initialize))
		request.Host = "demo.usememos.com"
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Accept", "application/json, text/event-stream")
		loopback := &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 5230}
		ctx := context.WithValue(request.Context(), http.LocalAddrContextKey, loopback)
		return request.WithContext(ctx)
	}

	t.Run("allows non-loopback host with no origin", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		mux.ServeHTTP(recorder, newRequest())
		require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	})

	t.Run("still rejects a disallowed origin", func(t *testing.T) {
		request := newRequest()
		request.Header.Set("Origin", "https://evil.example.com")
		recorder := httptest.NewRecorder()
		mux.ServeHTTP(recorder, request)
		require.Equal(t, http.StatusForbidden, recorder.Code)
	})
}

func initializeMCP(t *testing.T, mux http.Handler) {
	t.Helper()
	response := postMCP(t, mux, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params": map[string]any{
			"protocolVersion": "2025-06-18",
			"capabilities":    map[string]any{},
			"clientInfo": map[string]any{
				"name":    "memos-test",
				"version": "1.0.0",
			},
		},
	})
	require.NotNil(t, response["result"])
}

func postMCP(t *testing.T, mux http.Handler, payload map[string]any) map[string]any {
	t.Helper()
	data, err := json.Marshal(payload)
	require.NoError(t, err)

	request := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewReader(data))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json, text/event-stream")

	recorder := httptest.NewRecorder()
	mux.ServeHTTP(recorder, request)
	require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())

	var response map[string]any
	require.NoError(t, json.Unmarshal(recorder.Body.Bytes(), &response))
	return response
}

// TestMCPStatelessProtocol2026 drives the endpoint the way a 2026-07-28 client
// does: no initialize handshake, per-request _meta, and the standard MCP headers.
func TestMCPStatelessProtocol2026(t *testing.T) {
	mux := http.NewServeMux()
	var forwardedAuthorization string
	mux.Handle("GET /api/memos", httphandler.Func(func(w http.ResponseWriter, r *http.Request) error {
		forwardedAuthorization = r.Header.Get("Authorization")
		return httphandler.JSON(w, http.StatusOK, map[string]any{"memos": []any{}})
	}))
	service, err := NewMCPService(&profile.Profile{Version: "test-version"}, mux)
	require.NoError(t, err)
	service.RegisterRoutes(mux)

	meta := map[string]any{
		"io.modelcontextprotocol/protocolVersion":    "2026-07-28",
		"io.modelcontextprotocol/clientCapabilities": map[string]any{},
		"io.modelcontextprotocol/clientInfo":         map[string]any{"name": "memos-test", "version": "1.0.0"},
	}

	discover := postMCPWithHeaders(t, mux, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "server/discover",
		"params":  map[string]any{"_meta": meta},
	}, map[string]string{"Mcp-Method": "server/discover"})
	discoverResult, ok := discover["result"].(map[string]any)
	require.True(t, ok, discover)
	require.Contains(t, discoverResult["supportedVersions"], "2026-07-28")
	require.Equal(t, "complete", discoverResult["resultType"])
	capabilities, ok := discoverResult["capabilities"].(map[string]any)
	require.True(t, ok)
	require.Equal(t, map[string]any{}, capabilities["tools"], "tools capability must not advertise listChanged")
	require.NotContains(t, capabilities, "logging", "logging is deprecated and unused")
	require.Positive(t, discoverResult["ttlMs"])

	list := postMCPWithHeaders(t, mux, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/list",
		"params":  map[string]any{"_meta": meta},
	}, map[string]string{"Mcp-Method": "tools/list"})
	listResult, ok := list["result"].(map[string]any)
	require.True(t, ok, list)
	require.Len(t, listResult["tools"], len(curatedOperationIDs))
	require.Equal(t, float64(toolCatalogTTL.Milliseconds()), listResult["ttlMs"])
	require.Equal(t, "public", listResult["cacheScope"])

	call := postMCPWithHeaders(t, mux, map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "tools/call",
		"params": map[string]any{
			"_meta":     meta,
			"name":      "memo_list_memos",
			"arguments": map[string]any{},
		},
	}, map[string]string{
		"Mcp-Method":    "tools/call",
		"Mcp-Name":      "memo_list_memos",
		"Authorization": "Bearer test-token",
	})
	callResult, ok := call["result"].(map[string]any)
	require.True(t, ok, call)
	require.Equal(t, "complete", callResult["resultType"])
	require.Equal(t, map[string]any{"memos": []any{}}, callResult["structuredContent"])
	require.Equal(t, "Bearer test-token", forwardedAuthorization)
}

// TestMCPStatelessRejectsSessionMethods confirms the stateless transport shape
// required by 2026-07-28: no GET stream, no DELETE session teardown.
func TestMCPStatelessRejectsSessionMethods(t *testing.T) {
	mux := http.NewServeMux()
	service, err := NewMCPService(&profile.Profile{Version: "test-version"}, mux)
	require.NoError(t, err)
	service.RegisterRoutes(mux)

	for _, method := range []string{http.MethodGet, http.MethodDelete} {
		request := httptest.NewRequest(method, "/mcp", nil)
		request.Header.Set("Accept", "application/json, text/event-stream")
		recorder := httptest.NewRecorder()
		mux.ServeHTTP(recorder, request)
		require.Equal(t, http.StatusMethodNotAllowed, recorder.Code, method)
	}
}

// TestMCPRequestBodyLimitMatchesAPI guards against the SDK's 4 MiB default
// overriding the API-wide limit, which would break attachment uploads over MCP.
func TestMCPRequestBodyLimitMatchesAPI(t *testing.T) {
	mux := http.NewServeMux()
	var receivedBytes int
	mux.Handle("POST /api/attachments", httphandler.Func(func(w http.ResponseWriter, r *http.Request) error {
		body := map[string]any{}
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		content, ok := body["content"].(string)
		require.True(t, ok)
		receivedBytes = len(content)
		return httphandler.JSON(w, http.StatusOK, map[string]any{"name": "attachments/1"})
	}))
	service, err := NewMCPService(&profile.Profile{Version: "test-version"}, mux)
	require.NoError(t, err)
	service.RegisterRoutes(mux)

	content := strings.Repeat("A", 8<<20)
	response := postMCPWithHeaders(t, mux, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "attachment_create_attachment",
			"arguments": map[string]any{
				"body": map[string]any{
					"filename": "large.bin",
					"type":     "application/octet-stream",
					"content":  content,
				},
			},
		},
	}, nil)
	require.Contains(t, response, "result", response)
	require.Equal(t, len(content), receivedBytes)

	// Declare an over-limit Content-Length instead of allocating the body.
	request := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader("{}"))
	request.ContentLength = maxMCPRequestBytes + 1
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json, text/event-stream")
	recorder := httptest.NewRecorder()
	mux.ServeHTTP(recorder, request)
	require.Equal(t, http.StatusRequestEntityTooLarge, recorder.Code)
}

func postMCPWithHeaders(t *testing.T, mux http.Handler, payload map[string]any, headers map[string]string) map[string]any {
	t.Helper()
	data, err := json.Marshal(payload)
	require.NoError(t, err)

	request := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewReader(data))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json, text/event-stream")
	if _, hasMeta := payload["params"].(map[string]any)["_meta"]; hasMeta {
		request.Header.Set("Mcp-Protocol-Version", "2026-07-28")
	}
	for key, value := range headers {
		request.Header.Set(key, value)
	}

	recorder := httptest.NewRecorder()
	mux.ServeHTTP(recorder, request)
	require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())

	var response map[string]any
	require.NoError(t, json.Unmarshal(recorder.Body.Bytes(), &response))
	return response
}
