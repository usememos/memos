package test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"

	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/server/api"
	"github.com/usememos/memos/server/auth"
	"github.com/usememos/memos/store"
)

func TestCreateLinkedIdentityBindsCurrentUser(t *testing.T) {
	t.Parallel()

	ts := NewTestService(t)
	defer ts.Cleanup()

	ctx := context.Background()
	currentUser, err := ts.CreateRegularUser(ctx, "alice")
	require.NoError(t, err)

	mockIDP := newMockOAuthServer(t, "bind-code", "bind-access-token", map[string]any{
		"sub":   "google-sub-1",
		"name":  "Alice Example",
		"email": "alice@example.com",
	})
	defer mockIDP.Close()

	idpName := createTestingOAuthIdentityProvider(ctx, t, ts, mockIDP.URL, "google-bind")
	beforeUsers, err := ts.Store.ListUsers(ctx, &store.FindUser{})
	require.NoError(t, err)

	authCtx := ts.CreateUserContext(api.WithHeaderCarrier(ctx), currentUser.ID)
	response, err := ts.Service.CreateLinkedIdentity(authCtx, &apipb.CreateLinkedIdentityRequest{
		Parent:           api.BuildUserName(currentUser.Username),
		IdentityProvider: idpName,
		Code:             "bind-code",
		RedirectUri:      "http://localhost:8080/auth/callback",
	})
	require.NoError(t, err)
	require.NotNil(t, response)
	require.Equal(t, api.BuildUserName(currentUser.Username)+"/linkedIdentities/google-bind", response.Name)
	require.Equal(t, api.IdentityProviderNamePrefix+"google-bind", response.IdentityProvider)
	require.Equal(t, "google-sub-1", response.ExternalUid)

	afterUsers, err := ts.Store.ListUsers(ctx, &store.FindUser{})
	require.NoError(t, err)
	require.Len(t, afterUsers, len(beforeUsers))

	provider := "google-bind"
	externUID := "google-sub-1"
	identity, err := ts.Store.GetUserIdentity(ctx, &store.FindUserIdentity{
		Provider:  &provider,
		ExternUID: &externUID,
	})
	require.NoError(t, err)
	require.NotNil(t, identity)
	require.Equal(t, currentUser.ID, identity.UserID)
}

func TestCreateLinkedIdentityRejectsBindingIdentityLinkedToAnotherUser(t *testing.T) {
	t.Parallel()

	ts := NewTestService(t)
	defer ts.Cleanup()

	ctx := context.Background()
	owner, err := ts.CreateRegularUser(ctx, "owner")
	require.NoError(t, err)
	binder, err := ts.CreateRegularUser(ctx, "binder")
	require.NoError(t, err)

	mockIDP := newMockOAuthServer(t, "conflict-code", "conflict-access-token", map[string]any{
		"sub":   "google-sub-2",
		"name":  "Conflict Example",
		"email": "conflict@example.com",
	})
	defer mockIDP.Close()

	idpName := createTestingOAuthIdentityProvider(ctx, t, ts, mockIDP.URL, "google-conflict")
	_, err = ts.Store.CreateUserIdentity(ctx, &store.UserIdentity{
		UserID:    owner.ID,
		Provider:  "google-conflict",
		ExternUID: "google-sub-2",
	})
	require.NoError(t, err)

	authCtx := ts.CreateUserContext(api.WithHeaderCarrier(ctx), binder.ID)
	_, err = ts.Service.CreateLinkedIdentity(authCtx, &apipb.CreateLinkedIdentityRequest{
		Parent:           api.BuildUserName(binder.Username),
		IdentityProvider: idpName,
		Code:             "conflict-code",
		RedirectUri:      "http://localhost:8080/auth/callback",
	})
	require.Error(t, err)
	require.Equal(t, codes.AlreadyExists, status.Code(err))
}

func TestListAndDeleteLinkedIdentities(t *testing.T) {
	t.Parallel()

	ts := NewTestService(t)
	defer ts.Cleanup()

	ctx := context.Background()
	currentUser, err := ts.CreateRegularUser(ctx, "alice")
	require.NoError(t, err)

	_, err = ts.Store.CreateUserIdentity(ctx, &store.UserIdentity{
		UserID:    currentUser.ID,
		Provider:  "google",
		ExternUID: "alice@gmail.com",
	})
	require.NoError(t, err)

	authCtx := ts.CreateUserContext(ctx, currentUser.ID)
	listResp, err := ts.Service.ListLinkedIdentities(authCtx, &apipb.ListLinkedIdentitiesRequest{
		Parent: api.BuildUserName(currentUser.Username),
	})
	require.NoError(t, err)
	require.Len(t, listResp.LinkedIdentities, 1)
	linkedIdentityName := api.BuildUserName(currentUser.Username) + "/linkedIdentities/google"
	require.Equal(t, linkedIdentityName, listResp.LinkedIdentities[0].Name)
	require.Equal(t, api.IdentityProviderNamePrefix+"google", listResp.LinkedIdentities[0].IdentityProvider)
	require.Equal(t, "alice@gmail.com", listResp.LinkedIdentities[0].ExternalUid)

	got, err := ts.Service.GetLinkedIdentity(authCtx, &apipb.GetLinkedIdentityRequest{
		Name: linkedIdentityName,
	})
	require.NoError(t, err)
	require.Equal(t, linkedIdentityName, got.Name)
	require.Equal(t, api.IdentityProviderNamePrefix+"google", got.IdentityProvider)
	require.Equal(t, "alice@gmail.com", got.ExternalUid)

	_, err = ts.Service.DeleteLinkedIdentity(authCtx, &apipb.DeleteLinkedIdentityRequest{
		Name: linkedIdentityName,
	})
	require.NoError(t, err)

	listResp, err = ts.Service.ListLinkedIdentities(authCtx, &apipb.ListLinkedIdentitiesRequest{
		Parent: api.BuildUserName(currentUser.Username),
	})
	require.NoError(t, err)
	require.Empty(t, listResp.LinkedIdentities)
}

func TestListLinkedIdentitiesRequiresAuthentication(t *testing.T) {
	t.Parallel()

	ts := NewTestService(t)
	defer ts.Cleanup()

	ctx := context.Background()
	user, err := ts.CreateRegularUser(ctx, "linked-identity-auth")
	require.NoError(t, err)

	_, err = ts.Service.ListLinkedIdentities(ctx, &apipb.ListLinkedIdentitiesRequest{
		Parent: api.BuildUserName(user.Username),
	})
	require.Error(t, err)
	require.Equal(t, codes.Unauthenticated, status.Code(err))
}

func TestCreateLinkedIdentityRejectsSecondIdentityForSameProvider(t *testing.T) {
	t.Parallel()

	ts := NewTestService(t)
	defer ts.Cleanup()

	ctx := context.Background()
	currentUser, err := ts.CreateRegularUser(ctx, "alice")
	require.NoError(t, err)

	_, err = ts.Store.CreateUserIdentity(ctx, &store.UserIdentity{
		UserID:    currentUser.ID,
		Provider:  "google-provider",
		ExternUID: "google-sub-1",
	})
	require.NoError(t, err)

	mockIDP := newMockOAuthServer(t, "second-code", "second-access-token", map[string]any{
		"sub":   "google-sub-2",
		"name":  "Alice Example",
		"email": "alice@example.com",
	})
	defer mockIDP.Close()

	idpName := createTestingOAuthIdentityProvider(ctx, t, ts, mockIDP.URL, "google-provider")
	authCtx := ts.CreateUserContext(api.WithHeaderCarrier(ctx), currentUser.ID)

	_, err = ts.Service.CreateLinkedIdentity(authCtx, &apipb.CreateLinkedIdentityRequest{
		Parent:           api.BuildUserName(currentUser.Username),
		IdentityProvider: idpName,
		Code:             "second-code",
		RedirectUri:      "http://localhost:8080/auth/callback",
	})
	require.Error(t, err)
	require.Equal(t, codes.AlreadyExists, status.Code(err))
}

func createTestingOAuthIdentityProvider(ctx context.Context, t *testing.T, ts *TestService, serverURL, uid string) string {
	t.Helper()

	idp, err := ts.Store.CreateIdentityProvider(ctx, &storepb.IdentityProvider{
		Uid:  uid,
		Name: "Google",
		Type: storepb.IdentityProvider_OAUTH2,
		Config: &storepb.IdentityProviderConfig{
			Config: &storepb.IdentityProviderConfig_Oauth2Config{
				Oauth2Config: &storepb.OAuth2Config{
					ClientId:     "test-client-id",
					ClientSecret: "test-client-secret",
					AuthUrl:      serverURL + "/oauth2/authorize",
					TokenUrl:     serverURL + "/oauth2/token",
					UserInfoUrl:  serverURL + "/oauth2/userinfo",
					FieldMapping: &storepb.FieldMapping{
						Identifier:  "sub",
						DisplayName: "name",
						Email:       "email",
					},
				},
			},
		},
	})
	require.NoError(t, err)
	return api.IdentityProviderNamePrefix + idp.Uid
}

func newMockOAuthServer(t *testing.T, code, accessToken string, userInfo map[string]any) *httptest.Server {
	t.Helper()

	userInfoBytes, err := json.Marshal(userInfo)
	require.NoError(t, err)

	mux := http.NewServeMux()
	mux.HandleFunc("/oauth2/token", func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, http.MethodPost, r.Method)

		body, err := io.ReadAll(r.Body)
		require.NoError(t, err)
		values, err := url.ParseQuery(string(body))
		require.NoError(t, err)
		require.Equal(t, code, values.Get("code"))
		require.Equal(t, "authorization_code", values.Get("grant_type"))

		w.Header().Set("Content-Type", "application/json")
		err = json.NewEncoder(w).Encode(map[string]any{
			"access_token": accessToken,
			"token_type":   "Bearer",
			"expires_in":   3600,
		})
		require.NoError(t, err)
	})
	mux.HandleFunc("/oauth2/userinfo", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, err := w.Write(userInfoBytes)
		require.NoError(t, err)
	})

	return httptest.NewServer(mux)
}

func TestSessionEndpointsHandleMultipleCookieHeaders(t *testing.T) {
	t.Parallel()

	ts := NewTestService(t)
	defer ts.Cleanup()

	ctx := context.Background()
	user, err := ts.CreateRegularUser(ctx, "multicookie")
	require.NoError(t, err)

	apiHandler, err := ts.Service.NewHandler(ctx)
	require.NoError(t, err)

	addSession := func(tokenID string) string {
		t.Helper()
		refreshToken, expiresAt, err := auth.GenerateRefreshToken(user.ID, tokenID, []byte(ts.Secret))
		require.NoError(t, err)
		require.NoError(t, ts.Store.AddUserRefreshToken(ctx, user.ID, &storepb.RefreshTokensUserSetting_RefreshToken{
			TokenId:   tokenID,
			ExpiresAt: timestamppb.New(expiresAt),
			CreatedAt: timestamppb.Now(),
		}))
		return refreshToken
	}

	makeAccessToken := func() string {
		t.Helper()
		freshUser, err := ts.Store.GetUser(ctx, &store.FindUser{ID: &user.ID})
		require.NoError(t, err)
		accessToken, _, err := auth.GenerateAccessTokenV2(
			freshUser.ID, freshUser.Username, string(freshUser.Role), string(freshUser.RowStatus), freshUser.PasswordHash, []byte(ts.Secret),
		)
		require.NoError(t, err)
		return accessToken
	}

	// 1. RefreshToken succeeds when memos_refresh is in the second Cookie header.
	refreshJWT := addSession("refresh-session")
	req := httptest.NewRequest(http.MethodPost, "/memos.api.AuthService/RefreshToken", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Add("Cookie", "theme=dark")
	req.Header.Add("Cookie", auth.RefreshTokenCookieName+"="+refreshJWT)
	rec := httptest.NewRecorder()
	apiHandler.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var refreshResp struct {
		AccessToken string `json:"accessToken"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &refreshResp))
	require.NotEmpty(t, refreshResp.AccessToken)
	oldStored, err := ts.Store.GetUserRefreshTokenByID(ctx, user.ID, "refresh-session")
	require.NoError(t, err)
	require.Nil(t, oldStored)

	// 2. SignOut revokes the refresh token in the second Cookie header.
	signOutJWT := addSession("signout-session")
	req = httptest.NewRequest(http.MethodPost, "/memos.api.AuthService/SignOut", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+makeAccessToken())
	req.Header.Add("Cookie", "theme=dark")
	req.Header.Add("Cookie", auth.RefreshTokenCookieName+"="+signOutJWT)
	rec = httptest.NewRecorder()
	apiHandler.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	revoked, err := ts.Store.GetUserRefreshTokenByID(ctx, user.ID, "signout-session")
	require.NoError(t, err)
	require.Nil(t, revoked, "SignOut must revoke refresh token from subsequent Cookie header")

	// 3. Password update preserves the caller's session from the second Cookie header.
	keepJWT := addSession("keep-session")
	_ = addSession("other-session")
	body := `{"user":{"name":"users/` + user.Username + `","password":"new-password-123"},"updateMask":"password"}`
	req = httptest.NewRequest(http.MethodPost, "/memos.api.UserService/UpdateUser", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+makeAccessToken())
	req.Header.Add("Cookie", "theme=dark")
	req.Header.Add("Cookie", auth.RefreshTokenCookieName+"="+keepJWT)
	rec = httptest.NewRecorder()
	apiHandler.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	kept, err := ts.Store.GetUserRefreshTokenByID(ctx, user.ID, "keep-session")
	require.NoError(t, err)
	require.NotNil(t, kept, "caller's own session must be preserved on password change")
	other, err := ts.Store.GetUserRefreshTokenByID(ctx, user.ID, "other-session")
	require.NoError(t, err)
	require.Nil(t, other, "other sessions must be revoked on password change")
}
