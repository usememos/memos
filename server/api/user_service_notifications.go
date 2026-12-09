package api

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/pkg/errors"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/usememos/memos/core/access"
	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

func (s *APIService) ListUserNotifications(ctx context.Context, request *apipb.ListUserNotificationsRequest) (*apipb.ListUserNotificationsResponse, error) {
	user, err := s.resolveUserFromName(ctx, request.Parent)
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid user name: %v", err)
	}
	userID := user.ID

	// Verify the requesting user has permission to view these notifications
	currentUser, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user: %v", err)
	}
	if currentUser == nil {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}
	if currentUser.ID != userID {
		return nil, status.Errorf(codes.PermissionDenied, "permission denied")
	}

	// Fetch inbox items from storage.
	inboxes, err := s.Store.ListInboxes(ctx, &store.FindInbox{
		ReceiverID: &userID,
	})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list inboxes: %v", err)
	}

	// Convert storage layer inboxes to API notifications.
	userIDs := make([]int32, 0, len(inboxes)*2)
	for _, inbox := range inboxes {
		userIDs = append(userIDs, inbox.ReceiverID, inbox.SenderID)
	}
	usersByID, err := s.listUsersByID(ctx, userIDs)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list notification users: %v", err)
	}
	memosByID, err := s.listMemosByID(ctx, collectInboxMemoIDs(inboxes))
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list notification memos: %v", err)
	}
	spaceContext, err := s.loadSpaceInvitationNotificationContext(ctx, currentUser, inboxes)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list notification spaces: %v", err)
	}

	notifications := []*apipb.UserNotification{}
	for _, inbox := range inboxes {
		notification, err := s.convertInboxToUserNotificationWithUsersAndMemos(ctx, inbox, currentUser, usersByID, memosByID, spaceContext)
		if err != nil {
			if status.Code(err) == codes.NotFound {
				slog.Warn("Skipping notification with missing user",
					slog.Int64("notification_id", int64(inbox.ID)),
					slog.Int64("receiver_id", int64(inbox.ReceiverID)),
					slog.Int64("sender_id", int64(inbox.SenderID)),
				)
				continue
			}
			return nil, status.Errorf(codes.Internal, "failed to convert inbox: %v", err)
		}
		if notification == nil || notification.Type == apipb.UserNotification_TYPE_UNSPECIFIED {
			continue
		}
		notifications = append(notifications, notification)
	}

	return &apipb.ListUserNotificationsResponse{
		Notifications: notifications,
	}, nil
}

// UpdateUserNotification updates a notification's status (e.g., marking as read/archived).
// Only the notification owner can update their notifications.
func (s *APIService) UpdateUserNotification(ctx context.Context, request *apipb.UpdateUserNotificationRequest) (*apipb.UserNotification, error) {
	if request.Notification == nil {
		return nil, status.Errorf(codes.InvalidArgument, "notification is required")
	}
	if request.UpdateMask == nil || len(request.UpdateMask.Paths) == 0 {
		return nil, status.Errorf(codes.InvalidArgument, "update mask is required")
	}

	user, notificationID, err := s.resolveUserAndNotificationIDFromName(ctx, request.Notification.Name)
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid notification name: %v", err)
	}

	currentUser, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user: %v", err)
	}

	if currentUser == nil {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}
	if currentUser.ID != user.ID {
		return nil, status.Errorf(codes.PermissionDenied, "permission denied")
	}
	// Verify ownership before updating
	inboxes, err := s.Store.ListInboxes(ctx, &store.FindInbox{
		ID: &notificationID,
	})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get inbox: %v", err)
	}
	if len(inboxes) == 0 {
		return nil, status.Errorf(codes.NotFound, "notification not found")
	}
	inbox := inboxes[0]
	if inbox.ReceiverID != currentUser.ID {
		return nil, status.Errorf(codes.PermissionDenied, "permission denied")
	}
	memosByID, err := s.listMemosByID(ctx, collectInboxMemoIDs([]*store.Inbox{inbox}))
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list notification memos: %v", err)
	}
	spaceContext, err := s.loadSpaceInvitationNotificationContext(ctx, currentUser, []*store.Inbox{inbox})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list notification spaces: %v", err)
	}
	accessible, err := s.canAccessNotification(ctx, currentUser, inbox, memosByID, spaceContext)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to authorize notification: %v", err)
	}
	if !accessible {
		return nil, status.Errorf(codes.NotFound, "notification not found")
	}

	// Build update request based on field mask
	update := &store.UpdateInbox{
		ID: notificationID,
	}

	for _, path := range request.UpdateMask.Paths {
		switch path {
		case "status":
			// Convert API status enum to storage enum
			var inboxStatus store.InboxStatus
			switch request.Notification.Status {
			case apipb.UserNotification_UNREAD:
				inboxStatus = store.UNREAD
			case apipb.UserNotification_ARCHIVED:
				inboxStatus = store.ARCHIVED
			default:
				return nil, status.Errorf(codes.InvalidArgument, "invalid status")
			}
			update.Status = inboxStatus
		default:
			return nil, status.Errorf(codes.InvalidArgument, "invalid update path: %s", path)
		}
	}

	updatedInbox, err := s.Store.UpdateInbox(ctx, update)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to update inbox: %v", err)
	}

	notification, err := s.convertInboxToUserNotification(ctx, updatedInbox, currentUser)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to convert inbox: %v", err)
	}
	if notification == nil {
		return nil, status.Errorf(codes.NotFound, "notification not found")
	}

	return notification, nil
}

// DeleteUserNotification permanently deletes a notification.
// Only the notification owner can delete their notifications.
func (s *APIService) DeleteUserNotification(ctx context.Context, request *apipb.DeleteUserNotificationRequest) (*emptypb.Empty, error) {
	user, notificationID, err := s.resolveUserAndNotificationIDFromName(ctx, request.Name)
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid notification name: %v", err)
	}

	currentUser, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user: %v", err)
	}

	if currentUser == nil {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}
	if currentUser.ID != user.ID {
		return nil, status.Errorf(codes.PermissionDenied, "permission denied")
	}
	// Verify ownership before deletion
	inboxes, err := s.Store.ListInboxes(ctx, &store.FindInbox{
		ID: &notificationID,
	})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get inbox: %v", err)
	}
	if len(inboxes) == 0 {
		return nil, status.Errorf(codes.NotFound, "notification not found")
	}
	inbox := inboxes[0]
	if inbox.ReceiverID != currentUser.ID {
		return nil, status.Errorf(codes.PermissionDenied, "permission denied")
	}

	if err := s.Store.DeleteInbox(ctx, &store.DeleteInbox{
		ID: notificationID,
	}); err != nil {
		return nil, status.Errorf(codes.Internal, "failed to delete inbox: %v", err)
	}

	return &emptypb.Empty{}, nil
}

// convertInboxToUserNotification converts a storage-layer inbox to an API notification.
// This handles the mapping between the internal inbox representation and the public API.
func (s *APIService) convertInboxToUserNotification(ctx context.Context, inbox *store.Inbox, viewer *store.User) (*apipb.UserNotification, error) {
	usersByID, err := s.listUsersByID(ctx, []int32{inbox.ReceiverID, inbox.SenderID})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list notification users: %v", err)
	}
	memosByID, err := s.listMemosByID(ctx, collectInboxMemoIDs([]*store.Inbox{inbox}))
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list notification memos: %v", err)
	}
	spaceContext, err := s.loadSpaceInvitationNotificationContext(ctx, viewer, []*store.Inbox{inbox})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list notification spaces: %v", err)
	}
	return s.convertInboxToUserNotificationWithUsersAndMemos(ctx, inbox, viewer, usersByID, memosByID, spaceContext)
}

func collectInboxMemoIDs(inboxes []*store.Inbox) []int32 {
	memoIDs := make([]int32, 0, len(inboxes)*2)
	for _, inbox := range inboxes {
		if inbox == nil || inbox.Message == nil {
			continue
		}
		switch inbox.Message.Type {
		case storepb.InboxMessage_MEMO_COMMENT:
			payload := inbox.Message.GetMemoComment()
			if payload != nil {
				if payload.MemoId > 0 {
					memoIDs = append(memoIDs, payload.MemoId)
				}
				if payload.RelatedMemoId > 0 {
					memoIDs = append(memoIDs, payload.RelatedMemoId)
				}
			}
		case storepb.InboxMessage_MEMO_MENTION:
			payload := inbox.Message.GetMemoMention()
			if payload != nil {
				if payload.MemoId > 0 {
					memoIDs = append(memoIDs, payload.MemoId)
				}
				if payload.RelatedMemoId > 0 {
					memoIDs = append(memoIDs, payload.RelatedMemoId)
				}
			}
		case storepb.InboxMessage_REMINDER:
			if payload := inbox.Message.GetReminder(); payload != nil && payload.MemoId > 0 {
				memoIDs = append(memoIDs, payload.MemoId)
			}
		default:
			// Ignore notification types without memo references.
		}
	}
	return memoIDs
}

func (s *APIService) convertInboxToUserNotificationWithUsersAndMemos(ctx context.Context, inbox *store.Inbox, viewer *store.User, usersByID map[int32]*store.User, memosByID map[int32]*store.Memo, spaceContext *spaceInvitationNotificationContext) (*apipb.UserNotification, error) {
	accessible, err := s.canAccessNotification(ctx, viewer, inbox, memosByID, spaceContext)
	if err != nil {
		return nil, err
	}
	if !accessible {
		return nil, nil
	}
	receiver := usersByID[inbox.ReceiverID]
	if receiver == nil {
		return nil, status.Errorf(codes.NotFound, "notification receiver not found")
	}
	sender := usersByID[inbox.SenderID]
	if sender == nil {
		return nil, status.Errorf(codes.NotFound, "notification sender not found")
	}

	notification := &apipb.UserNotification{
		Name:       fmt.Sprintf("%s/notifications/%d", BuildUserName(receiver.Username), inbox.ID),
		Sender:     BuildUserName(sender.Username),
		SenderUser: convertUserFromStore(sender, viewer),
		CreateTime: timestamppb.New(time.Unix(inbox.CreatedTs, 0)),
	}

	// Convert status from storage enum to API enum
	switch inbox.Status {
	case store.UNREAD:
		notification.Status = apipb.UserNotification_UNREAD
	case store.ARCHIVED:
		notification.Status = apipb.UserNotification_ARCHIVED
	default:
		notification.Status = apipb.UserNotification_STATUS_UNSPECIFIED
	}

	// Extract notification type and payload from the inbox message.
	if inbox.Message != nil {
		switch inbox.Message.Type {
		case storepb.InboxMessage_MEMO_COMMENT:
			notification.Type = apipb.UserNotification_MEMO_COMMENT
			payload, err := s.convertMemoCommentNotificationPayload(inbox.Message, memosByID)
			if err != nil {
				return nil, err
			}
			if payload != nil {
				notification.Payload = &apipb.UserNotification_MemoComment{
					MemoComment: payload,
				}
			}
		case storepb.InboxMessage_MEMO_MENTION:
			notification.Type = apipb.UserNotification_MEMO_MENTION
			payload, err := s.convertMemoMentionNotificationPayload(inbox.Message, memosByID)
			if err != nil {
				return nil, err
			}
			if payload != nil {
				notification.Payload = &apipb.UserNotification_MemoMention{
					MemoMention: payload,
				}
			}
		case storepb.InboxMessage_SPACE_INVITATION:
			payload := convertSpaceInvitationNotificationPayload(inbox, viewer, spaceContext)
			if payload == nil {
				// The access check already required a pending or accepted
				// invitation; a missing payload means the space disappeared
				// in between. Fail closed.
				return nil, nil
			}
			notification.Type = apipb.UserNotification_SPACE_INVITATION
			notification.Payload = &apipb.UserNotification_SpaceInvitation{
				SpaceInvitation: payload,
			}
		case storepb.InboxMessage_REMINDER:
			payload, err := s.convertReminderNotificationPayload(inbox.Message, memosByID)
			if err != nil {
				return nil, err
			}
			if payload == nil {
				return nil, nil
			}
			notification.Type = apipb.UserNotification_REMINDER
			notification.Payload = &apipb.UserNotification_Reminder{Reminder: payload}
		default:
			notification.Type = apipb.UserNotification_TYPE_UNSPECIFIED
		}
	}

	return notification, nil
}

// canAccessNotification reports whether the viewer may still read every
// subject the notification refers to. Memo notifications require read access
// to each memo; a space invitation requires the viewer to hold the pending
// offer or to have accepted it.
func (s *APIService) canAccessNotification(ctx context.Context, viewer *store.User, inbox *store.Inbox, memosByID map[int32]*store.Memo, spaceContext *spaceInvitationNotificationContext) (bool, error) {
	if viewer == nil || viewer.RowStatus != store.Normal {
		return false, nil
	}
	if inbox == nil || inbox.Message == nil {
		return true, nil
	}
	check := func(id int32) (bool, error) {
		if id <= 0 {
			return false, nil
		}
		memo := memosByID[id]
		if memo == nil {
			return false, nil
		}
		readContext, err := s.buildMemoReadContextForViewer(ctx, memo, viewer, false, nil)
		if err != nil {
			if status.Code(err) == codes.NotFound {
				return false, nil
			}
			return false, err
		}
		return access.CheckMemoReadContext(readContext).Allowed(), nil
	}

	switch inbox.Message.Type {
	case storepb.InboxMessage_MEMO_COMMENT:
		payload := inbox.Message.GetMemoComment()
		if payload == nil {
			return false, nil
		}
		canReadComment, err := check(payload.MemoId)
		if err != nil || !canReadComment {
			return canReadComment, err
		}
		return check(payload.RelatedMemoId)
	case storepb.InboxMessage_MEMO_MENTION:
		payload := inbox.Message.GetMemoMention()
		if payload == nil {
			return false, nil
		}
		canReadMemo, err := check(payload.MemoId)
		if err != nil || !canReadMemo || payload.RelatedMemoId <= 0 {
			return canReadMemo, err
		}
		return check(payload.RelatedMemoId)
	case storepb.InboxMessage_SPACE_INVITATION:
		space, _, state := spaceContext.resolve(inbox.Message.GetSpaceInvitation().GetSpaceId())
		return space != nil && state != apipb.UserNotification_SpaceInvitationPayload_STATE_UNSPECIFIED, nil
	case storepb.InboxMessage_REMINDER:
		return check(inbox.Message.GetReminder().GetMemoId())
	default:
		return true, nil
	}
}

func (s *APIService) memoNotificationSnippet(memo *store.Memo) (string, error) {
	if memo == nil || memo.Content == "" {
		return "", nil
	}

	snippet, err := s.getMemoContentSnippet(memo.Content)
	if err != nil {
		return "", err
	}
	return snippet, nil
}

func (s *APIService) convertMemoCommentNotificationPayload(message *storepb.InboxMessage, memosByID map[int32]*store.Memo) (*apipb.UserNotification_MemoCommentPayload, error) {
	memoComment := message.GetMemoComment()
	if message == nil || message.Type != storepb.InboxMessage_MEMO_COMMENT || memoComment == nil {
		return nil, nil
	}

	commentMemo := memosByID[memoComment.MemoId]
	relatedMemo := memosByID[memoComment.RelatedMemoId]

	memoSnippet, err := s.memoNotificationSnippet(commentMemo)
	if err != nil {
		return nil, errors.Wrap(err, "failed to get comment memo snippet")
	}
	relatedMemoSnippet, err := s.memoNotificationSnippet(relatedMemo)
	if err != nil {
		return nil, errors.Wrap(err, "failed to get related memo snippet")
	}

	return &apipb.UserNotification_MemoCommentPayload{
		Memo:               fmt.Sprintf("%s%s", MemoNamePrefix, commentMemo.UID),
		RelatedMemo:        fmt.Sprintf("%s%s", MemoNamePrefix, relatedMemo.UID),
		MemoSnippet:        memoSnippet,
		RelatedMemoSnippet: relatedMemoSnippet,
	}, nil
}

func (s *APIService) convertMemoMentionNotificationPayload(message *storepb.InboxMessage, memosByID map[int32]*store.Memo) (*apipb.UserNotification_MemoMentionPayload, error) {
	memoMention := message.GetMemoMention()
	if message == nil || message.Type != storepb.InboxMessage_MEMO_MENTION || memoMention == nil {
		return nil, nil
	}

	memo := memosByID[memoMention.MemoId]

	memoSnippet, err := s.memoNotificationSnippet(memo)
	if err != nil {
		return nil, errors.Wrap(err, "failed to get mention memo snippet")
	}

	payload := &apipb.UserNotification_MemoMentionPayload{
		Memo:        fmt.Sprintf("%s%s", MemoNamePrefix, memo.UID),
		MemoSnippet: memoSnippet,
	}
	if memoMention.RelatedMemoId != 0 {
		relatedMemo := memosByID[memoMention.RelatedMemoId]
		if relatedMemo != nil {
			payload.RelatedMemo = fmt.Sprintf("%s%s", MemoNamePrefix, relatedMemo.UID)
			relatedMemoSnippet, err := s.memoNotificationSnippet(relatedMemo)
			if err != nil {
				return nil, errors.Wrap(err, "failed to get related memo snippet")
			}
			payload.RelatedMemoSnippet = relatedMemoSnippet
		}
	}

	return payload, nil
}

// convertReminderNotificationPayload returns the details of a REMINDER
// notification, or nil when its memo is gone.
func (s *APIService) convertReminderNotificationPayload(message *storepb.InboxMessage, memosByID map[int32]*store.Memo) (*apipb.UserNotification_ReminderPayload, error) {
	reminder := message.GetReminder()
	if reminder == nil {
		return nil, nil
	}
	memo := memosByID[reminder.MemoId]
	if memo == nil {
		return nil, nil
	}
	snippet, err := s.memoNotificationSnippet(memo)
	if err != nil {
		return nil, errors.Wrap(err, "failed to get reminder memo snippet")
	}
	return &apipb.UserNotification_ReminderPayload{
		Memo:        buildMemoName(memo.UID),
		MemoSnippet: snippet,
		DueTime:     timestamppb.New(time.Unix(reminder.DueTime, 0)),
	}, nil
}
