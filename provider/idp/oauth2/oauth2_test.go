package oauth2

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/provider/idp"
)

func TestNewIdentityProvider(t *testing.T) {
	tests := []struct {
		name        string
		config      *storepb.OAuth2Config
		containsErr string
	}{
		{
			name: "no tokenUrl",
			config: &storepb.OAuth2Config{
				ClientId:     "test-client-id",
				ClientSecret: "test-client-secret",
				AuthUrl:      "",
				TokenUrl:     "",
				UserInfoUrl:  "https://example.com/api/user",
				FieldMapping: &storepb.FieldMapping{
					Identifier: "login",
				},
			},
			containsErr: `the field "tokenUrl" is empty but required`,
		},
		{
			name: "no userInfoUrl",
			config: &storepb.OAuth2Config{
				ClientId:     "test-client-id",
				ClientSecret: "test-client-secret",
				AuthUrl:      "",
				TokenUrl:     "https://example.com/token",
				UserInfoUrl:  "",
				FieldMapping: &storepb.FieldMapping{
					Identifier: "login",
				},
			},
			containsErr: `the field "userInfoUrl" is empty but required`,
		},
		{
			name: "no field mapping identifier",
			config: &storepb.OAuth2Config{
				ClientId:     "test-client-id",
				ClientSecret: "test-client-secret",
				AuthUrl:      "",
				TokenUrl:     "https://example.com/token",
				UserInfoUrl:  "https://example.com/api/user",
				FieldMapping: &storepb.FieldMapping{
					Identifier: "",
				},
			},
			containsErr: `the field "fieldMapping.identifier" is empty but required`,
		},
		{
			name:        "nil config",
			config:      nil,
			containsErr: "oauth2 config is required",
		},
		{
			name: "nil field mapping",
			config: &storepb.OAuth2Config{
				ClientId:     "test-client-id",
				ClientSecret: "test-client-secret",
				TokenUrl:     "https://example.com/token",
				UserInfoUrl:  "https://example.com/api/user",
				FieldMapping: nil,
			},
			containsErr: `the field "fieldMapping.identifier" is empty but required`,
		},
		{
			name: "multiple missing fields checked deterministically",
			config: &storepb.OAuth2Config{
				ClientId:     "",
				ClientSecret: "",
				TokenUrl:     "https://example.com/token",
				UserInfoUrl:  "https://example.com/api/user",
				FieldMapping: &storepb.FieldMapping{
					Identifier: "login",
				},
			},
			containsErr: `the field "clientId" is empty but required`,
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(*testing.T) {
			_, err := NewIdentityProvider(test.config)
			assert.ErrorContains(t, err, test.containsErr)
		})
	}
}

func newMockServer(t *testing.T, code, accessToken string, userinfo []byte) *httptest.Server {
	const wantUserAgent = "usememos/memos (+https://github.com/usememos/memos)"
	mux := http.NewServeMux()

	var rawIDToken string
	mux.HandleFunc("/oauth2/token", func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, wantUserAgent, r.UserAgent())
		require.Equal(t, http.MethodPost, r.Method)

		body, err := io.ReadAll(r.Body)
		require.NoError(t, err)
		vals, err := url.ParseQuery(string(body))
		require.NoError(t, err)

		require.Equal(t, code, vals.Get("code"))
		require.Equal(t, "authorization_code", vals.Get("grant_type"))

		w.Header().Set("Content-Type", "application/json")
		err = json.NewEncoder(w).Encode(map[string]any{
			"access_token": accessToken,
			"token_type":   "Bearer",
			"expires_in":   3600,
			"id_token":     rawIDToken,
		})
		require.NoError(t, err)
	})
	mux.HandleFunc("/oauth2/userinfo", func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, wantUserAgent, r.UserAgent())
		w.Header().Set("Content-Type", "application/json")
		_, err := w.Write(userinfo)
		require.NoError(t, err)
	})

	s := httptest.NewServer(mux)

	return s
}

func TestIdentityProvider(t *testing.T) {
	ctx := context.Background()

	const (
		testClientID    = "test-client-id"
		testCode        = "test-code"
		testAccessToken = "test-access-token"
		testSubject     = "123456789"
		testName        = "John Doe"
		testEmail       = "john.doe@example.com"
	)
	userInfo, err := json.Marshal(
		map[string]any{
			"sub":   testSubject,
			"name":  testName,
			"email": testEmail,
		},
	)
	require.NoError(t, err)

	s := newMockServer(t, testCode, testAccessToken, userInfo)
	defer s.Close()

	oauth2, err := NewIdentityProvider(
		&storepb.OAuth2Config{
			ClientId:     testClientID,
			ClientSecret: "test-client-secret",
			TokenUrl:     fmt.Sprintf("%s/oauth2/token", s.URL),
			UserInfoUrl:  fmt.Sprintf("%s/oauth2/userinfo", s.URL),
			FieldMapping: &storepb.FieldMapping{
				Identifier:  "sub",
				DisplayName: "name",
				Email:       "email",
			},
		},
	)
	require.NoError(t, err)

	redirectURL := "https://example.com/oauth/callback"
	// Test without PKCE (backward compatibility)
	oauthToken, err := oauth2.ExchangeToken(ctx, redirectURL, testCode, "")
	require.NoError(t, err)
	require.Equal(t, testAccessToken, oauthToken)

	userInfoResult, err := oauth2.UserInfo(ctx, oauthToken)
	require.NoError(t, err)

	wantUserInfo := &idp.IdentityProviderUserInfo{
		Identifier:  testSubject,
		DisplayName: testName,
		Email:       testEmail,
	}
	assert.Equal(t, wantUserInfo, userInfoResult)
}

func TestIdentityProviderExchangeTokenClientAuthentication(t *testing.T) {
	const (
		clientID     = "test-client-id"
		clientSecret = "test-client-secret"
		code         = "test-code"
		accessToken  = "test-access-token"
		codeVerifier = "test-code-verifier"
	)

	tests := []struct {
		name             string
		acceptBasicAuth  bool
		expectedRequests int
	}{
		{
			name:             "client secret basic",
			acceptBasicAuth:  true,
			expectedRequests: 1,
		},
		{
			name:             "client secret post fallback",
			acceptBasicAuth:  false,
			expectedRequests: 2,
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			requestCount := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requestCount++
				require.NoError(t, r.ParseForm())
				require.Equal(t, code, r.Form.Get("code"))
				require.Equal(t, codeVerifier, r.Form.Get("code_verifier"))

				username, password, hasBasicAuth := r.BasicAuth()
				if test.acceptBasicAuth {
					require.True(t, hasBasicAuth)
					require.Equal(t, clientID, username)
					require.Equal(t, clientSecret, password)
					require.Empty(t, r.Form.Get("client_id"))
					require.Empty(t, r.Form.Get("client_secret"))
				} else if hasBasicAuth {
					http.Error(w, `{"error":"invalid_client"}`, http.StatusUnauthorized)
					return
				} else {
					require.Equal(t, clientID, r.Form.Get("client_id"))
					require.Equal(t, clientSecret, r.Form.Get("client_secret"))
				}

				w.Header().Set("Content-Type", "application/json")
				require.NoError(t, json.NewEncoder(w).Encode(map[string]any{
					"access_token": accessToken,
					"token_type":   "Bearer",
				}))
			}))
			defer server.Close()

			provider, err := NewIdentityProvider(&storepb.OAuth2Config{
				ClientId:     clientID,
				ClientSecret: clientSecret,
				TokenUrl:     server.URL,
				UserInfoUrl:  "https://example.com/oauth2/userinfo",
				FieldMapping: &storepb.FieldMapping{Identifier: "sub"},
			})
			require.NoError(t, err)

			token, err := provider.ExchangeToken(context.Background(), "https://example.com/auth/callback", code, codeVerifier)
			require.NoError(t, err)
			assert.Equal(t, accessToken, token)
			assert.Equal(t, test.expectedRequests, requestCount)
		})
	}
}

func TestIdentityProviderUserInfoNestedClaims(t *testing.T) {
	s := newMockServer(t, "", "", []byte(`{
		"profile": {"id": "123", "name": "Alice", "email": "alice@example.com"},
		"avatar": {"large": "https://example.com/avatar.png"}
	}`))
	defer s.Close()

	provider, err := NewIdentityProvider(&storepb.OAuth2Config{
		ClientId:     "test-client-id",
		ClientSecret: "test-client-secret",
		TokenUrl:     s.URL + "/oauth2/token",
		UserInfoUrl:  s.URL + "/oauth2/userinfo",
		FieldMapping: &storepb.FieldMapping{
			Identifier:  "profile.id",
			DisplayName: "profile.name",
			Email:       "profile.email",
			AvatarUrl:   "avatar.large",
		},
	})
	require.NoError(t, err)

	info, err := provider.UserInfo(t.Context(), "test-access-token")
	require.NoError(t, err)
	assert.Equal(t, &idp.IdentityProviderUserInfo{
		Identifier:  "123",
		DisplayName: "Alice",
		Email:       "alice@example.com",
		AvatarURL:   "https://example.com/avatar.png",
	}, info)
}

func TestClaimString(t *testing.T) {
	claims := map[string]any{
		"profile.id":   "literal",
		"profile.name": nil,
		"profile":      map[string]any{"id": "nested", "name": "Alice", "number": 123},
	}

	// An exact key takes precedence even when its value is not a string.
	assert.Equal(t, "literal", claimString(claims, "profile.id"))
	assert.Empty(t, claimString(claims, "profile.name"))
	assert.Empty(t, claimString(claims, "profile.number"))
	assert.Empty(t, claimString(claims, "profile.missing"))
	assert.Empty(t, claimString(claims, "profile.id.value"))
}

func TestIdentityProviderUserInfoNumericIdentifier(t *testing.T) {
	tests := []struct {
		name       string
		identifier string
		userInfo   string
		want       string
	}{
		{"number", "id", `{"id": 583231, "login": "octocat"}`, "583231"},
		{"nested number", "user.id", `{"user": {"id": 583231}}`, "583231"},
		{"beyond float64 precision", "id", `{"id": 9007199254740993}`, "9007199254740993"},
		{"numeric string", "id", `{"id": "00583231"}`, "00583231"},
		{"zero", "id", `{"id": 0}`, ""},
		{"negative", "id", `{"id": -1}`, ""},
		{"fraction", "id", `{"id": 1.5}`, ""},
		{"exponent", "id", `{"id": 1e3}`, ""},
		{"boolean", "id", `{"id": true}`, ""},
		{"object", "id", `{"id": {"value": 1}}`, ""},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			s := newMockServer(t, "", "", []byte(test.userInfo))
			defer s.Close()

			provider, err := NewIdentityProvider(&storepb.OAuth2Config{
				ClientId:     "test-client-id",
				ClientSecret: "test-client-secret",
				TokenUrl:     s.URL + "/oauth2/token",
				UserInfoUrl:  s.URL + "/oauth2/userinfo",
				FieldMapping: &storepb.FieldMapping{Identifier: test.identifier},
			})
			require.NoError(t, err)

			info, err := provider.UserInfo(t.Context(), "test-access-token")
			if test.want == "" {
				require.ErrorContains(t, err, "is not found in claims or has empty value")
				return
			}
			require.NoError(t, err)
			assert.Equal(t, test.want, info.Identifier)
		})
	}
}

func TestIdentityProviderUserInfoRejectsMalformedBody(t *testing.T) {
	tests := []struct {
		name          string
		body          string
		contentLength string
		wantErr       bool
	}{
		{"trailing whitespace", "{\"id\": \"123\"} \n", "", false},
		{"trailing text", `{"id": "123"} trailing`, "", true},
		{"second value", `{"id": "123"} {"id": "456"}`, "", true},
		{"cut short", `{"id": "123"}`, "100", true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				if test.contentLength != "" {
					w.Header().Set("Content-Length", test.contentLength)
				}
				_, _ = w.Write([]byte(test.body))
			}))
			defer s.Close()

			provider, err := NewIdentityProvider(&storepb.OAuth2Config{
				ClientId:     "test-client-id",
				ClientSecret: "test-client-secret",
				TokenUrl:     s.URL,
				UserInfoUrl:  s.URL,
				FieldMapping: &storepb.FieldMapping{Identifier: "id"},
			})
			require.NoError(t, err)

			_, err = provider.UserInfo(t.Context(), "test-access-token")
			if test.wantErr {
				require.ErrorContains(t, err, "failed to unmarshal response body")
				return
			}
			require.NoError(t, err)
		})
	}
}

func TestIdentityProviderUserInfoUsesContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer s.Close()

	oauth2, err := NewIdentityProvider(
		&storepb.OAuth2Config{
			ClientId:     "test-client-id",
			ClientSecret: "test-client-secret",
			TokenUrl:     "https://example.com/oauth2/token",
			UserInfoUrl:  s.URL,
			FieldMapping: &storepb.FieldMapping{
				Identifier: "sub",
			},
		},
	)
	require.NoError(t, err)

	_, err = oauth2.UserInfo(ctx, "test-access-token")
	require.Error(t, err)
	assert.ErrorContains(t, err, "failed to get user information")
}

func TestIdentityProviderPublicClientExchangeToken(t *testing.T) {
	const (
		clientID     = "public-client-id"
		code         = "public-code"
		codeVerifier = "public-code-verifier-0123456789abcdefghijklmnopqrstuvwxyz"
		redirectURL  = "http://localhost:8080/auth/callback"
		accessToken  = "public-access-token"
	)

	var tokenRequests int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tokenRequests++
		if r.Header.Get("Authorization") != "" {
			http.Error(w, `{"error":"invalid_client"}`, http.StatusUnauthorized)
			return
		}
		if err := r.ParseForm(); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if r.Form.Get("client_id") != clientID || r.Form.Get("client_secret") != "" ||
			r.Form.Get("code") != code || r.Form.Get("code_verifier") != codeVerifier ||
			r.Form.Get("redirect_uri") != redirectURL {
			http.Error(w, `{"error":"invalid_request"}`, http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": accessToken,
			"token_type":   "Bearer",
			"expires_in":   3600,
		})
	}))
	defer server.Close()

	provider, err := NewIdentityProvider(&storepb.OAuth2Config{
		ClientId:    clientID,
		TokenUrl:    server.URL,
		UserInfoUrl: "https://example.com/oauth2/userinfo",
		FieldMapping: &storepb.FieldMapping{
			Identifier: "sub",
		},
	})
	require.NoError(t, err)

	token, err := provider.ExchangeToken(context.Background(), redirectURL, code, codeVerifier)
	require.NoError(t, err)
	assert.Equal(t, accessToken, token)
	assert.Equal(t, 1, tokenRequests, "a public client must authenticate in one form-parameter request")
}

func TestIdentityProviderUserInfoRejectsNon2xx(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "upstream failure", http.StatusBadGateway)
	}))
	defer s.Close()

	oauth2, err := NewIdentityProvider(
		&storepb.OAuth2Config{
			ClientId:     "test-client-id",
			ClientSecret: "test-client-secret",
			TokenUrl:     "https://example.com/oauth2/token",
			UserInfoUrl:  s.URL,
			FieldMapping: &storepb.FieldMapping{
				Identifier: "sub",
			},
		},
	)
	require.NoError(t, err)

	_, err = oauth2.UserInfo(context.Background(), "test-access-token")
	require.Error(t, err)
	assert.ErrorContains(t, err, "userinfo request failed with status 502")
	assert.ErrorContains(t, err, "upstream failure")
}
