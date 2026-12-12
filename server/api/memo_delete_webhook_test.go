package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pkg/errors"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/fieldmaskpb"

	"github.com/usememos/memos/internal/webhook"
	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/server/auth"
	"github.com/usememos/memos/store"
)

func TestMemoUpdateAndDeleteWebhooksRespectCurrentReadAccess(t *testing.T) {
	ctx := context.Background()
	service := newIntegrationService(t)
	owner := createSpaceTestUser(ctx, t, service, "delete-webhook-owner", store.RoleUser)
	successor := createSpaceTestUser(ctx, t, service, "delete-webhook-successor", store.RoleUser)
	ownerCtx := userCtx(ctx, owner.ID)
	successorCtx := userCtx(ctx, successor.ID)

	space, err := service.CreateSpace(ownerCtx, &apipb.CreateSpaceRequest{
		SpaceId: "delete-webhook-space",
		Space:   &apipb.Space{Title: "Delete webhook space"},
	})
	require.NoError(t, err)
	inviteAndAcceptSpaceTestUser(ctx, t, service, owner, successor, space, apipb.SpaceMember_ADMIN)

	assignedSpace := space.Name
	hiddenMemo, err := service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "must not leave through a webhook",
			Visibility: apipb.Visibility_SPACE,
			Space:      &assignedSpace,
		},
	})
	require.NoError(t, err)
	readableMemo, err := service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{
			Content:    "readable deletion payload",
			Visibility: apipb.Visibility_PRIVATE,
		},
	})
	require.NoError(t, err)

	_, err = service.DeleteSpaceMember(successorCtx, &apipb.DeleteSpaceMemberRequest{
		Name: buildSpaceMemberName("delete-webhook-space", owner.Username),
	})
	require.NoError(t, err)
	_, err = service.GetMemo(ownerCtx, &apipb.GetMemoRequest{Name: hiddenMemo.Name})
	require.Equal(t, codes.PermissionDenied, status.Code(err))

	received := captureMemoWebhooks(ownerCtx, t, service, owner)

	_, err = service.UpdateMemo(successorCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: hiddenMemo.Name, Content: "still unreadable after a Space admin edit"},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content"}},
	})
	require.NoError(t, err, "the Space admin can edit a readable memo whose author has left")
	admin := createSpaceTestUser(ctx, t, service, "update-webhook-admin", store.RoleAdmin)
	adminCtx := userCtx(ctx, admin.ID)
	_, err = service.UpdateMemo(adminCtx, &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: hiddenMemo.Name, Content: "still unreadable after an instance admin edit"},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content"}},
	})
	require.NoError(t, err)
	_, err = service.SetMemoRelations(adminCtx, &apipb.SetMemoRelationsRequest{Name: hiddenMemo.Name})
	require.NoError(t, err)
	_, err = service.DeleteMemo(ownerCtx, &apipb.DeleteMemoRequest{Name: hiddenMemo.Name})
	require.NoError(t, err, "the author retains narrow lifecycle authority after losing membership")
	select {
	case body := <-received:
		require.Failf(t, "unreadable memo leaked through webhook", "received %s", body)
	case <-time.After(500 * time.Millisecond):
	}

	_, err = service.DeleteMemo(ownerCtx, &apipb.DeleteMemoRequest{Name: readableMemo.Name})
	require.NoError(t, err)
	var body []byte
	select {
	case body = <-received:
	case <-time.After(3 * time.Second):
		require.FailNow(t, "readable memo deletion webhook was not delivered")
	}
	payload := &memoWebhookPayload{}
	require.NoError(t, json.Unmarshal(body, payload))
	require.Equal(t, "memos.memo.deleted", payload.ActivityType)
	require.NotNil(t, payload.Memo)
	require.Equal(t, readableMemo.Name, payload.Memo.Name)
	require.Equal(t, "readable deletion payload", payload.Memo.Content)
	require.NotContains(t, string(body), hiddenMemo.Content)

	select {
	case extra := <-received:
		require.Failf(t, "unexpected additional deletion webhook", "received %s", extra)
	case <-time.After(200 * time.Millisecond):
	}
}

func TestDelegatedMemoUpdateDispatchesAfterEditorLosesReadAccess(t *testing.T) {
	t.Setenv("DRIVER", "sqlite")
	ctx := context.Background()
	service := newIntegrationService(t)
	owner := createSpaceTestUser(ctx, t, service, "update-webhook-owner", store.RoleUser)
	editor := createSpaceTestUser(ctx, t, service, "update-webhook-editor", store.RoleUser)
	ownerCtx := userCtx(ctx, owner.ID)
	space, err := service.CreateSpace(ownerCtx, &apipb.CreateSpaceRequest{
		SpaceId: "update-webhook-space",
		Space:   &apipb.Space{Title: "Shared notes"},
	})
	require.NoError(t, err)
	inviteAndAcceptSpaceTestUser(ctx, t, service, owner, editor, space, apipb.SpaceMember_ADMIN)

	memo, err := service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Content: "Shared memo", Visibility: apipb.Visibility_SPACE, Space: &space.Name},
	})
	require.NoError(t, err)
	received := captureMemoWebhooks(ownerCtx, t, service, owner)

	// Revoke the editor's membership after the write guard succeeds, so the
	// committed content is already unreadable to the editor on reload.
	trigger := fmt.Sprintf(`
		CREATE TRIGGER revoke_memo_editor_membership
		AFTER UPDATE OF content ON memo
		BEGIN
			DELETE FROM space_member WHERE space_id = NEW.space_id AND user_id = %d;
		END`, editor.ID)
	_, err = service.Store.GetDriver().GetDB().ExecContext(ctx, trigger)
	require.NoError(t, err)

	// A failed projection for this editor must not block either side effect.
	service.Store = store.New(&memoEditorResponseFailure{Driver: service.Store.GetDriver(), editorID: editor.ID}, service.Profile)
	t.Cleanup(func() { _ = service.Store.Close() })
	client := service.SSEHub.Subscribe()
	t.Cleanup(func() { service.SSEHub.Unsubscribe(client) })
	content := "Updated for @" + owner.Username
	response, err := service.UpdateMemo(userCtx(ctx, editor.ID), &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: memo.Name, Content: content},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content"}},
	})
	require.Equal(t, codes.PermissionDenied, status.Code(err))
	require.Nil(t, response)
	select {
	case event := <-client.events:
		require.Equal(t, memoChangedSSEFrame, string(event))
	default:
		require.FailNow(t, "committed memo update was not published")
	}

	committed, err := service.GetMemo(ownerCtx, &apipb.GetMemoRequest{Name: memo.Name})
	require.NoError(t, err)
	require.Equal(t, content, committed.Content)

	inboxes, err := service.Store.ListInboxes(ctx, &store.FindInbox{
		ReceiverID:  &owner.ID,
		MessageType: new(storepb.InboxMessage_MEMO_MENTION),
	})
	require.NoError(t, err)
	require.Len(t, inboxes, 1)
	require.Equal(t, editor.ID, inboxes[0].SenderID)

	select {
	case body := <-received:
		var payload memoWebhookPayload
		require.NoError(t, json.Unmarshal(body, &payload))
		require.Equal(t, "memos.memo.updated", payload.ActivityType)
		require.Equal(t, memo.Name, payload.Memo.GetName())
		require.Equal(t, content, payload.Memo.GetContent())
	case <-time.After(3 * time.Second):
		require.FailNow(t, "committed memo update webhook was not delivered")
	}
}

func TestDelegatedMemoUpdateDispatchesAfterEditorResponseFails(t *testing.T) {
	ctx := context.Background()
	service := newIntegrationService(t)
	owner := createSpaceTestUser(ctx, t, service, "projection-owner", store.RoleUser)
	editor := createSpaceTestUser(ctx, t, service, "projection-editor", store.RoleUser)
	ownerCtx := userCtx(ctx, owner.ID)
	space, err := service.CreateSpace(ownerCtx, &apipb.CreateSpaceRequest{
		SpaceId: "projection-space",
		Space:   &apipb.Space{Title: "Shared notes"},
	})
	require.NoError(t, err)
	inviteAndAcceptSpaceTestUser(ctx, t, service, owner, editor, space, apipb.SpaceMember_ADMIN)

	memo, err := service.CreateMemo(ownerCtx, &apipb.CreateMemoRequest{
		Memo: &apipb.Memo{Content: "Shared memo", Visibility: apipb.Visibility_SPACE, Space: &space.Name},
	})
	require.NoError(t, err)
	received := captureMemoWebhooks(ownerCtx, t, service, owner)

	client := service.SSEHub.Subscribe()
	t.Cleanup(func() { service.SSEHub.Unsubscribe(client) })
	// Keep the editor's membership so the response reaches ListReactions.
	// The webhook builds its payload under the owner's context.
	fault := &memoEditorResponseFailure{Driver: service.Store.GetDriver(), editorID: editor.ID}
	service.Store = store.New(fault, service.Profile)
	t.Cleanup(func() { _ = service.Store.Close() })

	content := "Updated for @" + owner.Username
	response, err := service.UpdateMemo(userCtx(ctx, editor.ID), &apipb.UpdateMemoRequest{
		Memo:       &apipb.Memo{Name: memo.Name, Content: content},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"content"}},
	})
	require.Equal(t, codes.Internal, status.Code(err))
	require.True(t, fault.triggered.Load(), "the editor's response must reach the injected projection failure")
	require.Nil(t, response)
	select {
	case event := <-client.events:
		require.Equal(t, memoChangedSSEFrame, string(event))
	default:
		require.FailNow(t, "committed memo update was not published")
	}

	committed, err := service.GetMemo(ownerCtx, &apipb.GetMemoRequest{Name: memo.Name})
	require.NoError(t, err)
	require.Equal(t, content, committed.Content)

	inboxes, err := service.Store.ListInboxes(ctx, &store.FindInbox{
		ReceiverID:  &owner.ID,
		MessageType: new(storepb.InboxMessage_MEMO_MENTION),
	})
	require.NoError(t, err)
	require.Len(t, inboxes, 1)
	require.Equal(t, editor.ID, inboxes[0].SenderID)

	select {
	case body := <-received:
		var payload memoWebhookPayload
		require.NoError(t, json.Unmarshal(body, &payload))
		require.Equal(t, "memos.memo.updated", payload.ActivityType)
		require.Equal(t, memo.Name, payload.Memo.GetName())
		require.Equal(t, content, payload.Memo.GetContent())
	case <-time.After(3 * time.Second):
		require.FailNow(t, "committed memo update webhook was not delivered")
	}
}

type memoEditorResponseFailure struct {
	store.Driver
	editorID  int32
	triggered atomic.Bool
}

func (d *memoEditorResponseFailure) ListReactions(ctx context.Context, find *store.FindReaction) ([]*store.Reaction, error) {
	if auth.GetUserID(ctx) == d.editorID {
		d.triggered.Store(true)
		return nil, errors.New("could not build the editor's response")
	}
	return d.Driver.ListReactions(ctx, find)
}

// The integration service owns the underlying driver.
func (*memoEditorResponseFailure) Close() error {
	return nil
}

func captureMemoWebhooks(ownerCtx context.Context, t *testing.T, service *APIService, owner *store.User) <-chan []byte {
	t.Helper()
	received := make(chan []byte, 4)
	receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		received <- body
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"code":0}`))
	}))
	t.Cleanup(receiver.Close)
	receiverHost, _, err := net.SplitHostPort(receiver.Listener.Addr().String())
	require.NoError(t, err)
	require.NoError(t, webhook.ConfigurePrivateDestinationAllowlist([]string{receiverHost}))
	t.Cleanup(func() {
		require.NoError(t, webhook.ConfigurePrivateDestinationAllowlist(nil))
	})
	_, err = service.CreateUserWebhook(ownerCtx, &apipb.CreateUserWebhookRequest{
		Parent:  BuildUserName(owner.Username),
		Webhook: &apipb.UserWebhook{DisplayName: "capture-memo-webhooks", Url: receiver.URL},
	})
	require.NoError(t, err)
	return received
}
