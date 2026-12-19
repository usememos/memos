package test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/server/api"
	"github.com/usememos/memos/store"
)

func TestSSORejectsUnsupportedIdentityProviderTypeWithoutPanic(t *testing.T) {
	tests := []struct {
		name             string
		identifierFilter string
	}{
		{name: "without identifier filter", identifierFilter: ""},
		{name: "with identifier filter", identifierFilter: "^alice$"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			ts := NewTestService(t)
			defer ts.Cleanup()

			ctx := context.Background()
			user, err := ts.CreateRegularUser(ctx, "alice")
			require.NoError(t, err)

			idp, err := ts.Store.CreateIdentityProvider(ctx, &storepb.IdentityProvider{
				Uid:              "legacy-idp",
				Name:             "Legacy Provider",
				Type:             storepb.IdentityProvider_TYPE_UNSPECIFIED,
				IdentifierFilter: tc.identifierFilter,
			})
			require.NoError(t, err)

			idpName := api.IdentityProviderNamePrefix + idp.Uid

			_, err = signInWithTestingSSO(ctx, ts, idpName, "any-code")
			require.Error(t, err)
			require.Equal(t, codes.Unimplemented, status.Code(err))

			userCtx := ts.CreateUserContext(ctx, user.ID)
			_, err = ts.Service.CreateLinkedIdentity(userCtx, &apipb.CreateLinkedIdentityRequest{
				Parent:           api.BuildUserName(user.Username),
				IdentityProvider: idpName,
				Code:             "any-code",
				RedirectUri:      "http://localhost:8080/auth/callback",
			})
			require.Error(t, err)
			require.Equal(t, codes.Unimplemented, status.Code(err))
		})
	}
}

func TestSSOSignInSanitizesAvatarURL(t *testing.T) {
	tests := []struct {
		name       string
		rawAvatar  string
		wantAvatar string
	}{
		{name: "https avatar preserved", rawAvatar: "https://avatars.example.com/u/1.png", wantAvatar: "https://avatars.example.com/u/1.png"},
		{name: "trimmed https avatar preserved", rawAvatar: "  https://avatars.example.com/u/2.png  ", wantAvatar: "https://avatars.example.com/u/2.png"},
		{name: "javascript scheme dropped", rawAvatar: "javascript:alert(1)", wantAvatar: ""},
		{name: "html data URI dropped", rawAvatar: "data:text/html,<script>alert(1)</script>", wantAvatar: ""},
		{name: "svg data URI dropped", rawAvatar: "data:image/svg+xml;base64,PHN2Zy8+", wantAvatar: ""},
		{name: "scheme-relative URL dropped", rawAvatar: "//evil.example/avatar.png", wantAvatar: ""},
		{name: "empty hostname dropped", rawAvatar: "https://:8080/avatar.png", wantAvatar: ""},
		{name: "control characters dropped", rawAvatar: "https://avatars.example.com/a\nb.png", wantAvatar: ""},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			ts := NewTestService(t)
			defer ts.Cleanup()

			ctx := context.Background()
			mockIDP := newMockOAuthServer(t, "avatar-code", "avatar-token", map[string]any{
				"sub":     "alice",
				"name":    "Alice",
				"picture": tc.rawAvatar,
			})
			defer mockIDP.Close()

			idp, err := ts.Store.CreateIdentityProvider(ctx, &storepb.IdentityProvider{
				Uid:  "avatar-idp",
				Name: "Avatar Provider",
				Type: storepb.IdentityProvider_OAUTH2,
				Config: &storepb.IdentityProviderConfig{
					Config: &storepb.IdentityProviderConfig_Oauth2Config{
						Oauth2Config: &storepb.OAuth2Config{
							ClientId:     "test-client",
							ClientSecret: "test-secret",
							AuthUrl:      mockIDP.URL + "/oauth2/authorize",
							TokenUrl:     mockIDP.URL + "/oauth2/token",
							UserInfoUrl:  mockIDP.URL + "/oauth2/userinfo",
							FieldMapping: &storepb.FieldMapping{
								Identifier:  "sub",
								DisplayName: "name",
								AvatarUrl:   "picture",
							},
						},
					},
				},
			})
			require.NoError(t, err)

			resp, err := signInWithTestingSSO(ctx, ts, api.IdentityProviderNamePrefix+idp.Uid, "avatar-code")
			require.NoError(t, err)
			require.Equal(t, tc.wantAvatar, resp.User.AvatarUrl)

			storedUser, err := ts.Store.GetUser(ctx, &store.FindUser{Username: &resp.User.Username})
			require.NoError(t, err)
			require.NotNil(t, storedUser)
			require.Equal(t, tc.wantAvatar, storedUser.AvatarURL)
		})
	}
}
