package notification

import (
	"context"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/internal/email"
	"github.com/usememos/memos/internal/profile"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
	teststore "github.com/usememos/memos/store/test"
)

func TestEmailMemoReadCreatorLifecycle(t *testing.T) {
	ctx := context.Background()
	st := teststore.NewTestingStore(ctx, t)
	defer st.Close()
	dispatcher := NewEmailDispatcher(nil, st, nil)

	creator, err := st.CreateUser(ctx, &store.User{Username: "email-memo-creator", Role: store.RoleUser, PasswordHash: "hash"})
	require.NoError(t, err)
	viewer, err := st.CreateUser(ctx, &store.User{Username: "email-memo-viewer", Role: store.RoleUser, PasswordHash: "hash"})
	require.NoError(t, err)
	memo, err := st.CreateMemo(ctx, &store.Memo{
		UID: "email-memo-creator-lifecycle", CreatorID: creator.ID, Content: "memo", Visibility: store.Protected,
	})
	require.NoError(t, err)
	archived := store.Archived
	_, err = st.UpdateUser(ctx, &store.UpdateUser{ID: creator.ID, RowStatus: &archived})
	require.NoError(t, err)

	readable, err := dispatcher.listMemosByID(ctx, []int32{memo.ID}, viewer.ID)
	require.NoError(t, err)
	require.Contains(t, readable, memo.ID, "archiving the creator must not narrow an active PROTECTED memo")

	_, err = st.GetDriver().GetDB().ExecContext(ctx,
		fmt.Sprintf("UPDATE memo SET creator_id = 2147483000 WHERE id = %d", memo.ID))
	require.NoError(t, err)
	danglingMemo, err := st.GetMemo(ctx, &store.FindMemo{ID: &memo.ID})
	require.NoError(t, err)
	require.NotNil(t, danglingMemo)
	readable, err = dispatcher.listMemosByID(ctx, []int32{danglingMemo.ID}, viewer.ID)
	require.NoError(t, err)
	require.NotContains(t, readable, danglingMemo.ID, "email rendering must fail closed for a missing memo creator")
}

func TestEmailSpaceInvitationFailsClosedWithoutPendingOffer(t *testing.T) {
	ctx := context.Background()
	st := teststore.NewTestingStore(ctx, t)
	defer st.Close()
	dispatcher := NewEmailDispatcher(&profile.Profile{InstanceURL: "https://memos.example.com/"}, st, nil)

	inviter, err := st.CreateUser(ctx, &store.User{Username: "email-space-inviter", Nickname: "Ada", Role: store.RoleUser, PasswordHash: "hash"})
	require.NoError(t, err)
	invitee, err := st.CreateUser(ctx, &store.User{Username: "email-space-invitee", Email: "invitee@example.com", Role: store.RoleUser, PasswordHash: "hash"})
	require.NoError(t, err)
	space, err := st.CreateSpace(ctx, &store.Space{UID: "email-space", Title: "Design team"}, inviter.ID)
	require.NoError(t, err)
	_, err = st.CreateSpaceInvitation(ctx, &store.SpaceInvitation{SpaceID: space.ID, UserID: invitee.ID, Role: store.SpaceMemberRoleAdmin}, inviter.ID)
	require.NoError(t, err)

	inbox := &store.Inbox{
		SenderID:   inviter.ID,
		ReceiverID: invitee.ID,
		Status:     store.UNREAD,
		Message: &storepb.InboxMessage{
			Type:    storepb.InboxMessage_SPACE_INVITATION,
			Payload: &storepb.InboxMessage_SpaceInvitation{SpaceInvitation: &storepb.InboxMessage_SpaceInvitationPayload{SpaceId: space.ID}},
		},
	}
	message, err := dispatcher.buildInboxEmailMessage(ctx, inbox, invitee, inviter, nil)
	require.NoError(t, err)
	require.NotNil(t, message)
	require.Equal(t, []string{"invitee@example.com"}, message.To)
	require.Equal(t, `[Memos] Ada invited you to join "Design team"`, message.Subject)
	require.Contains(t, message.Body, `Ada invited you to join the Space "Design team" as an administrator.`)
	require.Contains(t, message.Body, "https://memos.example.com/inbox")

	require.NoError(t, st.DeclineSpaceInvitation(ctx, &store.DeclineSpaceInvitation{SpaceID: space.ID, UserID: invitee.ID}, invitee.ID))
	message, err = dispatcher.buildInboxEmailMessage(ctx, inbox, invitee, inviter, nil)
	require.NoError(t, err)
	require.Nil(t, message, "a declined invitation must not be emailed")
}

func TestDispatchInboxEmailSkipsArchivedReceiver(t *testing.T) {
	ctx := context.Background()
	st := teststore.NewTestingStore(ctx, t)
	defer st.Close()

	_, err := st.UpsertInstanceSetting(ctx, &storepb.InstanceSetting{
		Key: storepb.InstanceSettingKey_NOTIFICATION,
		Value: &storepb.InstanceSetting_NotificationSetting{
			NotificationSetting: &storepb.InstanceNotificationSetting{
				Email: &storepb.InstanceNotificationSetting_EmailSetting{
					Enabled:   true,
					SmtpHost:  "smtp.example.com",
					SmtpPort:  587,
					FromEmail: "noreply@example.com",
				},
			},
		},
	})
	require.NoError(t, err)

	var sent []*email.Message
	dispatcher := NewEmailDispatcher(&profile.Profile{InstanceURL: "https://memos.example.com"}, st, func(_ *email.Config, msg *email.Message) {
		sent = append(sent, msg)
	})

	sender, err := st.CreateUser(ctx, &store.User{Username: "email-sender", Nickname: "Alice", Role: store.RoleUser, PasswordHash: "hash"})
	require.NoError(t, err)
	receiver, err := st.CreateUser(ctx, &store.User{Username: "email-receiver", Email: "receiver@example.com", Role: store.RoleUser, PasswordHash: "hash"})
	require.NoError(t, err)
	publicMemo, err := st.CreateMemo(ctx, &store.Memo{
		UID:        "email-archived-receiver-public-memo",
		CreatorID:  sender.ID,
		Content:    "hello @email-receiver",
		Visibility: store.Public,
	})
	require.NoError(t, err)
	commentMemo, err := st.CreateMemo(ctx, &store.Memo{
		UID:        "email-archived-receiver-comment-memo",
		CreatorID:  sender.ID,
		Content:    "comment",
		Visibility: store.Public,
	})
	require.NoError(t, err)

	mentionInbox := &store.Inbox{
		ID:         1,
		SenderID:   sender.ID,
		ReceiverID: receiver.ID,
		Status:     store.UNREAD,
		Message: &storepb.InboxMessage{
			Type: storepb.InboxMessage_MEMO_MENTION,
			Payload: &storepb.InboxMessage_MemoMention{
				MemoMention: &storepb.InboxMessage_MemoMentionPayload{MemoId: publicMemo.ID},
			},
		},
	}
	commentInbox := &store.Inbox{
		ID:         2,
		SenderID:   sender.ID,
		ReceiverID: receiver.ID,
		Status:     store.UNREAD,
		Message: &storepb.InboxMessage{
			Type: storepb.InboxMessage_MEMO_COMMENT,
			Payload: &storepb.InboxMessage_MemoComment{
				MemoComment: &storepb.InboxMessage_MemoCommentPayload{MemoId: commentMemo.ID, RelatedMemoId: publicMemo.ID},
			},
		},
	}

	// Active receiver receives the email normally.
	require.NoError(t, dispatcher.DispatchInboxEmail(ctx, mentionInbox))
	require.Len(t, sent, 1)

	// Archive receiver: subsequent dispatches, memo reads, and access checks must fail closed.
	archived := store.Archived
	archivedReceiver, err := st.UpdateUser(ctx, &store.UpdateUser{ID: receiver.ID, RowStatus: &archived})
	require.NoError(t, err)

	sent = nil
	require.NoError(t, dispatcher.DispatchInboxEmail(ctx, mentionInbox))
	require.NoError(t, dispatcher.DispatchInboxEmail(ctx, commentInbox))
	require.Empty(t, sent, "archived receiver must not receive notification emails")

	readable, err := dispatcher.listMemosByID(ctx, []int32{publicMemo.ID}, receiver.ID)
	require.NoError(t, err)
	require.Empty(t, readable, "listMemosByID must not return memos for an archived viewer")
	require.False(t, canViewerAccessMemo(archivedReceiver, publicMemo))
}
