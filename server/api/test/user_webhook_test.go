package test

import (
	"context"
	"encoding/base64"
	"testing"

	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/fieldmaskpb"

	apipb "github.com/usememos/memos/proto/gen/api"
)

func TestUpdateUserWebhookRejectsUnsupportedUpdateMask(t *testing.T) {
	ctx := context.Background()
	ts := NewTestService(t)
	defer ts.Cleanup()

	user, err := ts.CreateRegularUser(ctx, "webhook-mask-user")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)
	created, err := ts.Service.CreateUserWebhook(userCtx, &apipb.CreateUserWebhookRequest{
		Parent:  "users/" + user.Username,
		Webhook: &apipb.UserWebhook{DisplayName: "initial", Url: "https://example.com/postreceive"},
	})
	require.NoError(t, err)
	update := func(webhook *apipb.UserWebhook, paths ...string) (*apipb.UserWebhook, error) {
		webhook.Name = created.Name
		return ts.Service.UpdateUserWebhook(userCtx, &apipb.UpdateUserWebhookRequest{
			Webhook:    webhook,
			UpdateMask: &fieldmaskpb.FieldMask{Paths: paths},
		})
	}
	stored := func() *apipb.UserWebhook {
		list, err := ts.Service.ListUserWebhooks(userCtx, &apipb.ListUserWebhooksRequest{Parent: "users/" + user.Username})
		require.NoError(t, err)
		require.Len(t, list.Webhooks, 1)
		return list.Webhooks[0]
	}

	updated, err := update(&apipb.UserWebhook{DisplayName: "renamed", Url: "https://example.com/renamed"}, "display_name", "url")
	require.NoError(t, err)
	require.Equal(t, "renamed", updated.DisplayName)
	require.Equal(t, "https://example.com/renamed", updated.Url)

	secret := "whsec_" + base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))
	updated, err = update(&apipb.UserWebhook{SigningSecret: secret}, "signing_secret")
	require.NoError(t, err)
	require.True(t, updated.SigningSecretSet)
	revealed, err := ts.Service.GetUserWebhookSigningSecret(userCtx, &apipb.GetUserWebhookSigningSecretRequest{Name: created.Name})
	require.NoError(t, err)
	require.Equal(t, secret, revealed.SigningSecret)

	before := stored()
	require.Equal(t, "renamed", before.DisplayName)
	require.Equal(t, "https://example.com/renamed", before.Url)

	for name, paths := range map[string][]string{
		"camel case path":      {"displayName"},
		"unknown path":         {"unknown"},
		"name path":            {"name"},
		"output only path":     {"signing_secret_set"},
		"mixed supported path": {"display_name", "unknown"},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := update(&apipb.UserWebhook{DisplayName: "must-not-apply", Url: "https://example.com/must-not-apply"}, paths...)
			require.Equal(t, codes.InvalidArgument, status.Code(err))
			require.Contains(t, err.Error(), "unsupported update mask path: "+paths[len(paths)-1])
			after := stored()
			require.Equal(t, before.DisplayName, after.DisplayName)
			require.Equal(t, before.Url, after.Url)
			require.Equal(t, before.SigningSecretSet, after.SigningSecretSet)
			revealed, err := ts.Service.GetUserWebhookSigningSecret(userCtx, &apipb.GetUserWebhookSigningSecretRequest{Name: created.Name})
			require.NoError(t, err)
			require.Equal(t, secret, revealed.SigningSecret)
		})
	}

	updated, err = ts.Service.UpdateUserWebhook(userCtx, &apipb.UpdateUserWebhookRequest{
		Webhook: &apipb.UserWebhook{Name: created.Name, DisplayName: "all-fields", Url: "https://example.com/all-fields"},
	})
	require.NoError(t, err)
	require.Equal(t, "all-fields", updated.DisplayName)
	require.Equal(t, "https://example.com/all-fields", updated.Url)
}
