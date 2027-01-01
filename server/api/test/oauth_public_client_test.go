package test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/fieldmaskpb"

	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/server/api"
	"github.com/usememos/memos/store"
)

const publicOAuthCodeVerifier = "public-client-code-verifier-0123456789abcdefghij"

type publicOAuthServer struct {
	*httptest.Server
	mu               sync.Mutex
	tokenRequests    int
	userInfoRequests int
	tokenForms       []url.Values
	tokenAuthHeaders []string
}

func newPublicOAuthServer(t *testing.T, subject string) *publicOAuthServer {
	t.Helper()
	server := &publicOAuthServer{}
	mux := http.NewServeMux()
	mux.HandleFunc("/oauth2/token", func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		server.mu.Lock()
		server.tokenRequests++
		server.tokenForms = append(server.tokenForms, r.Form)
		server.tokenAuthHeaders = append(server.tokenAuthHeaders, r.Header.Get("Authorization"))
		server.mu.Unlock()
		if r.Header.Get("Authorization") != "" || r.Form.Get("client_secret") != "" {
			http.Error(w, `{"error":"invalid_client"}`, http.StatusUnauthorized)
			return
		}
		if r.Form.Get("client_id") != "public-client" || r.Form.Get("code_verifier") != publicOAuthCodeVerifier {
			http.Error(w, `{"error":"invalid_request"}`, http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": "public-access-token",
			"token_type":   "Bearer",
			"expires_in":   3600,
		})
	})
	mux.HandleFunc("/oauth2/userinfo", func(w http.ResponseWriter, _ *http.Request) {
		server.mu.Lock()
		server.userInfoRequests++
		server.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"sub": subject})
	})
	server.Server = httptest.NewServer(mux)
	return server
}

func createPublicOAuthIdentityProvider(ctx context.Context, t *testing.T, ts *TestService, serverURL string) *apipb.IdentityProvider {
	t.Helper()
	admin, err := ts.CreateHostUser(ctx, "public-oauth-admin")
	require.NoError(t, err)
	created, err := ts.Service.CreateIdentityProvider(ts.CreateUserContext(ctx, admin.ID), &apipb.CreateIdentityProviderRequest{
		IdentityProviderId: "public-sso",
		IdentityProvider: &apipb.IdentityProvider{
			Title: "Public SSO",
			Type:  apipb.IdentityProvider_OAUTH2,
			Config: &apipb.IdentityProviderConfig{
				Config: &apipb.IdentityProviderConfig_Oauth2Config{
					Oauth2Config: &apipb.OAuth2Config{
						ClientId:     "public-client",
						AuthUrl:      serverURL + "/oauth2/authorize",
						TokenUrl:     serverURL + "/oauth2/token",
						UserInfoUrl:  serverURL + "/oauth2/userinfo",
						FieldMapping: &apipb.FieldMapping{Identifier: "sub"},
					},
				},
			},
		},
	})
	require.NoError(t, err)
	require.Equal(t, "identity-providers/public-sso", created.Name)
	return created
}

func TestPublicOAuth2ClientSignIn(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	mockIDP := newPublicOAuthServer(t, "public-user")
	defer mockIDP.Close()
	provider := createPublicOAuthIdentityProvider(ctx, t, ts, mockIDP.URL)

	stored, err := ts.Store.GetIdentityProvider(ctx, &store.FindIdentityProvider{UID: new("public-sso")})
	require.NoError(t, err)
	require.NotNil(t, stored)
	require.Empty(t, stored.GetConfig().GetOauth2Config().GetClientSecret())
	require.Empty(t, stored.GetConfig().GetOauth2Config().GetScopes())

	response, err := ts.Service.SignIn(api.WithHeaderCarrier(ctx), &apipb.SignInRequest{
		Credentials: &apipb.SignInRequest_SsoCredentials_{
			SsoCredentials: &apipb.SignInRequest_SsoCredentials{
				IdentityProvider: provider.Name,
				Code:             "public-code",
				RedirectUri:      "http://localhost:8080/auth/callback",
				CodeVerifier:     publicOAuthCodeVerifier,
			},
		},
	})
	require.NoError(t, err)
	require.NotEmpty(t, response.AccessToken)

	mockIDP.mu.Lock()
	require.Len(t, mockIDP.tokenForms, 1)
	require.Equal(t, 1, mockIDP.userInfoRequests)
	require.Equal(t, "public-client", mockIDP.tokenForms[0].Get("client_id"))
	require.Equal(t, publicOAuthCodeVerifier, mockIDP.tokenForms[0].Get("code_verifier"))
	require.False(t, mockIDP.tokenForms[0].Has("client_secret"))
	require.Empty(t, mockIDP.tokenAuthHeaders[0])
	mockIDP.mu.Unlock()

	providerUID, externUID := "public-sso", "public-user"
	identity, err := ts.Store.GetUserIdentity(ctx, &store.FindUserIdentity{Provider: &providerUID, ExternUID: &externUID})
	require.NoError(t, err)
	require.NotNil(t, identity, "public client sign-in must link the external identity")
	user, err := ts.Store.GetUser(ctx, &store.FindUser{ID: &identity.UserID})
	require.NoError(t, err)
	require.NotNil(t, user)
	require.Equal(t, "public-user", user.Username)
}

func TestPublicOAuth2ClientLinkIdentity(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	mockIDP := newPublicOAuthServer(t, "public-link-subject")
	defer mockIDP.Close()
	provider := createPublicOAuthIdentityProvider(ctx, t, ts, mockIDP.URL)
	user, err := ts.CreateRegularUser(ctx, "public-link-user")
	require.NoError(t, err)

	_, err = ts.Service.CreateLinkedIdentity(ts.CreateUserContext(api.WithHeaderCarrier(ctx), user.ID), &apipb.CreateLinkedIdentityRequest{
		Parent:           api.BuildUserName(user.Username),
		IdentityProvider: provider.Name,
		Code:             "public-code",
		RedirectUri:      "http://localhost:8080/auth/callback",
		CodeVerifier:     publicOAuthCodeVerifier,
	})
	require.NoError(t, err)

	providerUID, externUID := "public-sso", "public-link-subject"
	identity, err := ts.Store.GetUserIdentity(ctx, &store.FindUserIdentity{UserID: &user.ID, Provider: &providerUID})
	require.NoError(t, err)
	require.NotNil(t, identity)
	require.Equal(t, externUID, identity.ExternUID)
	mockIDP.mu.Lock()
	defer mockIDP.mu.Unlock()
	require.Len(t, mockIDP.tokenForms, 1)
	require.Equal(t, publicOAuthCodeVerifier, mockIDP.tokenForms[0].Get("code_verifier"))
	require.False(t, mockIDP.tokenForms[0].Has("client_secret"))
	require.Empty(t, mockIDP.tokenAuthHeaders[0])
}

func TestPublicOAuth2ClientRequiresCodeVerifier(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	mockIDP := newPublicOAuthServer(t, "public-user")
	defer mockIDP.Close()
	provider := createPublicOAuthIdentityProvider(ctx, t, ts, mockIDP.URL)
	redirectURI := "http://localhost:8080/auth/callback"

	t.Run("sign in", func(t *testing.T) {
		_, err := ts.Service.SignIn(api.WithHeaderCarrier(ctx), &apipb.SignInRequest{
			Credentials: &apipb.SignInRequest_SsoCredentials_{
				SsoCredentials: &apipb.SignInRequest_SsoCredentials{
					IdentityProvider: provider.Name,
					Code:             "public-code",
					RedirectUri:      redirectURI,
				},
			},
		})
		require.Error(t, err)
		require.Equal(t, codes.InvalidArgument, status.Code(err))
		require.Contains(t, status.Convert(err).Message(), "code_verifier")
	})

	t.Run("account binding", func(t *testing.T) {
		user, err := ts.CreateRegularUser(ctx, "public-linker")
		require.NoError(t, err)
		userCtx := ts.CreateUserContext(api.WithHeaderCarrier(ctx), user.ID)
		_, err = ts.Service.CreateLinkedIdentity(userCtx, &apipb.CreateLinkedIdentityRequest{
			Parent:           api.BuildUserName(user.Username),
			IdentityProvider: provider.Name,
			Code:             "public-code",
			RedirectUri:      redirectURI,
		})
		require.Error(t, err)
		require.Equal(t, codes.InvalidArgument, status.Code(err))
		require.Contains(t, status.Convert(err).Message(), "code_verifier")
	})

	mockIDP.mu.Lock()
	require.Zero(t, mockIDP.tokenRequests, "public clients must fail before calling the token endpoint")
	require.Zero(t, mockIDP.userInfoRequests)
	mockIDP.mu.Unlock()
}

func TestPublicOAuth2ClientKeepsStoredSecretOnEmptyUpdate(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	admin, err := ts.CreateHostUser(ctx, "secret-admin")
	require.NoError(t, err)
	adminCtx := ts.CreateUserContext(ctx, admin.ID)
	created, err := ts.Service.CreateIdentityProvider(adminCtx, &apipb.CreateIdentityProviderRequest{
		IdentityProviderId: "confidential",
		IdentityProvider: &apipb.IdentityProvider{
			Title: "Confidential",
			Type:  apipb.IdentityProvider_OAUTH2,
			Config: &apipb.IdentityProviderConfig{
				Config: &apipb.IdentityProviderConfig_Oauth2Config{
					Oauth2Config: &apipb.OAuth2Config{
						ClientId:     "confidential-client",
						ClientSecret: "stored-secret",
						AuthUrl:      "https://idp.example.com/authorize",
						TokenUrl:     "https://idp.example.com/token",
						UserInfoUrl:  "https://idp.example.com/userinfo",
						Scopes:       []string{"openid"},
						FieldMapping: &apipb.FieldMapping{Identifier: "sub"},
					},
				},
			},
		},
	})
	require.NoError(t, err)
	_, err = ts.Service.UpdateIdentityProvider(adminCtx, &apipb.UpdateIdentityProviderRequest{
		IdentityProvider: &apipb.IdentityProvider{
			Name:  created.Name,
			Title: "Confidential renamed",
			Type:  apipb.IdentityProvider_OAUTH2,
			Config: &apipb.IdentityProviderConfig{
				Config: &apipb.IdentityProviderConfig_Oauth2Config{
					Oauth2Config: &apipb.OAuth2Config{
						ClientId:     "confidential-client",
						ClientSecret: "",
						AuthUrl:      "https://idp.example.com/authorize",
						TokenUrl:     "https://idp.example.com/token",
						UserInfoUrl:  "https://idp.example.com/userinfo",
						Scopes:       []string{"openid"},
						FieldMapping: &apipb.FieldMapping{Identifier: "sub"},
					},
				},
			},
		},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"title", "config"}},
	})
	require.NoError(t, err)
	stored, err := ts.Store.GetIdentityProvider(ctx, &store.FindIdentityProvider{UID: new("confidential")})
	require.NoError(t, err)
	require.NotNil(t, stored)
	require.Equal(t, "stored-secret", stored.GetConfig().GetOauth2Config().GetClientSecret())
}
