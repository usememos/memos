package api

import (
	"context"

	"github.com/pkg/errors"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/usememos/memos/core/access"
	"github.com/usememos/memos/internal/webhook"
	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/server/auth"
	"github.com/usememos/memos/store"
)

const memoUpdatedWebhookActivity = "memos.memo.updated"

// DispatchMemoCreatedWebhook dispatches a webhook when a memo is created.
func (s *APIService) DispatchMemoCreatedWebhook(ctx context.Context, memo *apipb.Memo) error {
	return s.dispatchMemoRelatedWebhook(ctx, memo, "memos.memo.created")
}

// DispatchMemoUpdatedWebhook dispatches webhook when memo is updated.
func (s *APIService) DispatchMemoUpdatedWebhook(ctx context.Context, memo *apipb.Memo) error {
	return s.dispatchMemoRelatedWebhook(ctx, memo, memoUpdatedWebhookActivity)
}

// DispatchMemoDeletedWebhook dispatches webhook when memo is deleted.
func (s *APIService) DispatchMemoDeletedWebhook(ctx context.Context, memo *apipb.Memo) error {
	return s.dispatchMemoRelatedWebhook(ctx, memo, "memos.memo.deleted")
}

// DispatchMemoCommentCreatedWebhook dispatches webhook to the related memo owner when a comment is created.
func (s *APIService) DispatchMemoCommentCreatedWebhook(
	ctx context.Context,
	comment, relatedMemo *store.Memo,
	relatedMemoCreatorID int32,
) error {
	receiver, err := s.Store.GetUser(ctx, &store.FindUser{ID: &relatedMemoCreatorID})
	if err != nil {
		return err
	}
	if receiver == nil || receiver.RowStatus != store.Normal {
		return nil
	}
	for _, subject := range []*store.Memo{comment, relatedMemo} {
		readContext, err := s.buildMemoReadContextForViewer(ctx, subject, receiver, false, nil)
		if err != nil {
			return errors.Wrap(err, "failed to resolve webhook subject access")
		}
		decision := access.CheckMemoReadContext(readContext)
		if !decision.Allowed() {
			return nil
		}
	}
	// The request context belongs to the comment author, but the webhook belongs
	// to the context memo's author. Build the prepared payload under the receiver's
	// identity before it enters the existing asynchronous delivery queue.
	receiverCtx := auth.SetUserInContext(ctx, receiver, "")
	reactions, err := s.Store.ListReactions(receiverCtx, &store.FindReaction{MemoID: &comment.ID})
	if err != nil {
		return err
	}
	attachments, err := s.Store.ListAttachments(receiverCtx, &store.FindAttachment{MemoID: &comment.ID})
	if err != nil {
		return err
	}
	relations, err := s.loadMemoRelations(receiverCtx, comment)
	if err != nil {
		return err
	}
	commentMessage, err := s.convertMemoFromStore(receiverCtx, comment, reactions, attachments, relations)
	if err != nil {
		return err
	}
	webhooks, err := s.Store.GetUserWebhooks(ctx, relatedMemoCreatorID)
	if err != nil {
		return err
	}
	for _, hook := range webhooks {
		webhook.PostAsync(newMemoWebhookRequest(hook, "memos.memo.comment.created", commentMessage))
	}
	return nil
}

func (s *APIService) dispatchMemoRelatedWebhook(ctx context.Context, memo *apipb.Memo, activityType string) error {
	creator, err := ResolveUserByName(ctx, s.Store, memo.Creator)
	if err != nil {
		return status.Errorf(codes.InvalidArgument, "invalid memo creator")
	}
	if creator == nil {
		return status.Errorf(codes.NotFound, "memo creator not found")
	}
	// Attachment and relation updates can also come from an administrator.
	if activityType == memoUpdatedWebhookActivity && auth.GetUserID(ctx) != creator.ID {
		return s.dispatchMemoUpdatedWebhookAsCreator(ctx, creator.ID, memo.Name)
	}
	webhooks, err := s.Store.GetUserWebhooks(ctx, creator.ID)
	if err != nil {
		return err
	}
	for _, hook := range webhooks {
		webhook.PostAsync(newMemoWebhookRequest(hook, activityType, memo))
	}
	return nil
}

func (s *APIService) getMemoAsCreator(ctx context.Context, creatorID int32, name string) (*apipb.Memo, error) {
	creator, err := s.Store.GetUser(ctx, &store.FindUser{ID: &creatorID})
	if err != nil || !access.IsActiveUser(creator) {
		return nil, err
	}
	memo, err := s.GetMemo(auth.SetUserInContext(ctx, creator, ""), &apipb.GetMemoRequest{Name: name})
	switch status.Code(err) {
	case codes.NotFound, codes.PermissionDenied, codes.Unauthenticated:
		return nil, nil
	default:
		return memo, err
	}
}

func (s *APIService) dispatchMemoUpdatedWebhookAsCreator(ctx context.Context, creatorID int32, memoName string) error {
	hooks, err := s.Store.GetUserWebhooks(ctx, creatorID)
	if err != nil || len(hooks) == 0 {
		return err
	}
	payload, err := s.getMemoAsCreator(ctx, creatorID, memoName)
	if err != nil || payload == nil {
		return err
	}
	for _, hook := range hooks {
		webhook.PostAsync(newMemoWebhookRequest(hook, memoUpdatedWebhookActivity, payload))
	}
	return nil
}

// memoWebhookPayload is the JSON body delivered to user webhooks for memo
// activity. Field names are part of the webhook contract.
type memoWebhookPayload struct {
	// URL is the destination the payload was sent to.
	URL string `json:"url"`
	// ActivityType names the event, for example "memos.memo.created".
	ActivityType string `json:"activityType"`
	// Creator is the resource name of the memo creator. Format: users/{user}
	Creator string `json:"creator"`
	// Memo is the memo that triggered the event.
	Memo *apipb.Memo `json:"memo"`
}

func newMemoWebhookRequest(hook *storepb.WebhooksUserSetting_Webhook, activityType string, memo *apipb.Memo) *webhook.Request {
	return &webhook.Request{
		URL:           hook.Url,
		Label:         activityType,
		SigningSecret: hook.SigningSecret,
		Payload: &memoWebhookPayload{
			URL:          hook.Url,
			ActivityType: activityType,
			Creator:      memo.Creator,
			Memo:         memo,
		},
	}
}

// memoSnippetLength is how much of a memo its snippet carries. A snippet is drawn on one line that
// the client cuts to its own width, so it is long enough to fill a wide row rather than sized for
// a narrow one.
const memoSnippetLength = 160

func (s *APIService) getMemoContentSnippet(content string) (string, error) {
	// Use goldmark service for snippet generation
	snippet, err := s.MarkdownService.GenerateSnippet([]byte(content), memoSnippetLength)
	if err != nil {
		return "", errors.Wrap(err, "failed to generate snippet")
	}
	return snippet, nil
}

// parseMemoOrderBy parses the order_by field and sets the appropriate ordering in memoFind.
// Follows AIP-132: supports comma-separated list of fields with optional "desc" suffix.
// Example: "pinned desc, create_time desc" or "update_time asc".
