package api

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"

	"github.com/usememos/memos/core/access"
	"github.com/usememos/memos/internal/motionphoto"
	"github.com/usememos/memos/internal/ratelimit"
	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

const (
	MebiByte = 1024 * 1024

	// defaultJPEGQuality is the JPEG quality used when re-encoding images for EXIF stripping.
	// Quality 95 maintains visual quality while ensuring metadata is removed.
	defaultJPEGQuality        = 95
	maxBatchDeleteAttachments = 100
)

// exifCapableImageTypes defines image formats that may contain EXIF metadata.
// These formats will have their EXIF metadata stripped on upload for privacy.
var exifCapableImageTypes = map[string]bool{
	"image/jpeg": true,
	"image/jpg":  true,
	"image/tiff": true,
	"image/webp": true,
	"image/heic": true,
	"image/heif": true,
}

// extensionMimeTypeFallbacks maps image extensions that Go's builtin MIME
// table does not cover. HEIC/HEIF files are the common case: browsers report
// an empty MIME type for them, Go's builtin table omits the extension, and
// http.DetectContentType cannot sniff the ISO BMFF container, so without
// this fallback these uploads are stored as "application/octet-stream" on
// minimal runtimes that ship no system MIME database (e.g. the Alpine image).
var extensionMimeTypeFallbacks = map[string]string{
	".heic": "image/heic",
	".heif": "image/heif",
}

// detectAttachmentMimeType resolves the MIME type for an uploaded file that
// arrived without a client-supplied type. It prefers the filename extension
// (including the curated fallback above, which keeps the result identical on
// machines with and without a system MIME database), then sniffs the content
// as a last resort.
func detectAttachmentMimeType(filename string, content []byte) string {
	ext := strings.ToLower(filepath.Ext(filename))
	if mimeType, ok := extensionMimeTypeFallbacks[ext]; ok {
		return mimeType
	}
	if mimeType := mime.TypeByExtension(ext); mimeType != "" {
		return mimeType
	}
	return http.DetectContentType(content)
}

func (s *APIService) prepareAttachment(ctx context.Context, request *apipb.CreateAttachmentRequest) (*store.Attachment, error) {
	user, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user: %v", err)
	}
	if user == nil {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}

	// Validate required fields
	if request.Attachment == nil {
		return nil, status.Errorf(codes.InvalidArgument, "attachment is required")
	}
	if request.Attachment.Filename == "" {
		return nil, status.Errorf(codes.InvalidArgument, "filename is required")
	}
	if !validateFilename(request.Attachment.Filename) {
		return nil, status.Errorf(codes.InvalidArgument, "filename contains invalid characters or format")
	}
	normalizedMimeType := request.Attachment.Type
	if normalizedMimeType == "" {
		mimeType := detectAttachmentMimeType(request.Attachment.Filename, request.Attachment.Content)
		if normalizedType, ok := normalizeMimeType(mimeType); ok {
			normalizedMimeType = normalizedType
		}
	}
	if normalizedMimeType == "" {
		normalizedMimeType = "application/octet-stream"
	}
	normalizedType, ok := normalizeMimeType(normalizedMimeType)
	if !ok {
		return nil, status.Errorf(codes.InvalidArgument, "invalid MIME type format")
	}
	request.Attachment.Type = normalizedType

	attachmentUID, err := ValidateAndGenerateUID(request.AttachmentId)
	if err != nil {
		return nil, err
	}

	create := &store.Attachment{
		UID:             attachmentUID,
		CreatorID:       user.ID,
		CreatorUsername: &user.Username,
		Filename:        request.Attachment.Filename,
		Type:            request.Attachment.Type,
	}

	inputMotionMedia, err := validateClientMotionMedia(request.Attachment.MotionMedia, attachmentUID)
	if err != nil {
		return nil, err
	}
	if inputMotionMedia != nil {
		create.Payload = ensureAttachmentPayload(create.Payload)
		create.Payload.MotionMedia = inputMotionMedia
	}
	inputMediaMetadata, err := validateClientMediaMetadata(request.Attachment.MediaMetadata, request.Attachment.Type)
	if err != nil {
		return nil, err
	}
	if inputMediaMetadata != nil {
		create.Payload = ensureAttachmentPayload(create.Payload)
		create.Payload.MediaMetadata = inputMediaMetadata
	}

	if request.Attachment.Memo != nil {
		memoUID, err := ExtractMemoUIDFromName(*request.Attachment.Memo)
		if err != nil {
			return nil, status.Errorf(codes.InvalidArgument, "invalid memo name: %v", err)
		}
		memo, err := s.Store.GetMemo(ctx, &store.FindMemo{UID: &memoUID})
		if err != nil {
			return nil, status.Errorf(codes.Internal, "failed to find memo: %v", err)
		}
		if memo == nil {
			return nil, status.Errorf(codes.NotFound, "memo not found: %s", *request.Attachment.Memo)
		}
		policy, err := s.authorizeMemoManagement(ctx, memo, user)
		if err != nil {
			return nil, err
		}
		if err := s.requireAssignedMemoWritable(ctx, memo, user); err != nil {
			return nil, err
		}
		create.MemoID = &memo.ID
		create.Policy = policy
	}

	return create, nil
}

func (s *APIService) CreateAttachment(ctx context.Context, request *apipb.CreateAttachmentRequest) (*apipb.Attachment, error) {
	create, err := s.prepareAttachment(ctx, request)
	if err != nil {
		return nil, err
	}
	if err := s.throttleAndCharge(ratelimit.ScopeUploadUser, userKey(create.CreatorID), 1); err != nil {
		return nil, err
	}
	instanceStorageSetting, err := s.Store.GetInstanceStorageSetting(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get instance storage setting: %v", err)
	}
	content := request.Attachment.Content
	if err := s.checkUploadQuota(ctx, create.CreatorID, int64(len(content))); err != nil {
		return nil, err
	}
	create.Size = int64(len(content))
	return s.processAndSaveAttachment(ctx, create, instanceStorageSetting, bytes.NewReader(content))
}

// attachmentSource is the file content handed to the processing pipeline: a
// bytes.Reader for the one-shot RPC, an *os.File for a chunked upload.
type attachmentSource interface {
	io.ReadSeeker
	io.ReaderAt
}

// processAndSaveAttachment detects motion photos, strips EXIF metadata, stores
// the content, and creates the database row. create.Size must hold the source
// length on entry; it is updated when stripping re-encodes the image.
func (s *APIService) processAndSaveAttachment(ctx context.Context, create *store.Attachment, instanceStorageSetting *storepb.InstanceStorageSetting, source attachmentSource) (*apipb.Attachment, error) {
	if err := s.processAndStoreContent(ctx, create, instanceStorageSetting, source, true); err != nil {
		return nil, err
	}
	return s.persistAttachment(ctx, create, instanceStorageSetting)
}

// processAndStoreContent strips EXIF metadata and writes the content to the
// default storage, filling in create's storage fields. With detectMotion, a
// JPEG that is an Android motion photo becomes a motion container and keeps
// its embedded video unstripped. It creates no database row.
func (s *APIService) processAndStoreContent(ctx context.Context, create *store.Attachment, instanceStorageSetting *storepb.InstanceStorageSetting, source attachmentSource, detectMotion bool) error {
	if detectMotion && create.Payload.GetMotionMedia() == nil && (create.Type == "image/jpeg" || create.Type == "image/jpg") {
		detected, err := motionphoto.DetectJPEGReader(source, create.Size)
		if err != nil {
			return status.Errorf(codes.Internal, "failed to inspect motion photo: %v", err)
		}
		if detected != nil {
			create.Payload = ensureAttachmentPayload(create.Payload)
			create.Payload.MotionMedia = &storepb.MotionMedia{
				Family:                  storepb.MotionMediaFamily_ANDROID_MOTION_PHOTO,
				Role:                    storepb.MotionMediaRole_CONTAINER,
				GroupId:                 create.UID,
				PresentationTimestampUs: detected.PresentationTimestampUs,
				HasEmbeddedVideo:        true,
			}
		}
	}

	content := io.ReadSeeker(source)
	// Strip EXIF metadata from images for privacy protection. Motion photo
	// containers are kept intact because re-encoding would drop the video.
	// The decision uses the sniffed bytes as well as the declared type, so a
	// client cannot skip stripping by labeling a JPEG as something else.
	needsExifStrip, err := shouldStripExifContent(source, create.Type)
	if err != nil {
		return status.Errorf(codes.Internal, "failed to inspect attachment content: %v", err)
	}
	if needsExifStrip && !isAndroidMotionContainer(create.Payload.GetMotionMedia()) {
		release, err := s.acquireImageProcessingSlot(ctx)
		if err != nil {
			return status.Errorf(codes.ResourceExhausted, "too many image processing requests")
		}
		stripped, stripErr := stripImageExif(source, create.Type)
		release()
		if stripErr != nil {
			// Log warning but continue with original image to ensure uploads don't fail.
			slog.Warn("failed to strip EXIF metadata from image",
				slog.String("type", create.Type),
				slog.String("filename", create.Filename),
				slog.String("error", stripErr.Error()))
		} else {
			// Sniffing can identify an image after metadata was validated against a declared video type.
			if create.Payload.GetMediaMetadata().GetVideo() != nil {
				return status.Errorf(codes.InvalidArgument, "video metadata requires a video MIME type")
			}
			content = bytes.NewReader(stripped)
			create.Size = int64(len(stripped))
			// Keep the stored type in step with the encoder, which writes everything but PNG as JPEG.
			if create.Type != "image/png" {
				create.Type = "image/jpeg"
			}
		}
	}

	if _, err := content.Seek(0, io.SeekStart); err != nil {
		return status.Errorf(codes.Internal, "failed to rewind attachment content: %v", err)
	}
	if err := saveAttachmentContent(ctx, s.Profile, s.Store, create, instanceStorageSetting, content); err != nil {
		return status.Errorf(codes.Internal, "failed to save attachment blob: %v", err)
	}
	return nil
}

func (s *APIService) persistAttachment(ctx context.Context, create *store.Attachment, instanceStorageSetting *storepb.InstanceStorageSetting) (*apipb.Attachment, error) {
	attachment, err := s.Store.CreateAttachment(ctx, create)
	if err != nil {
		createErr := mapMemoWriteError(err, "failed to create attachment")
		persistedObject, cleanupErr := cleanupSavedAttachmentBlob(ctx, s.Store, create, instanceStorageSetting)
		if cleanupErr != nil {
			slog.Error("failed to compensate attachment storage after database create failure",
				slog.String("attachment_uid", create.UID),
				slog.String("storage_type", create.StorageType.String()),
				slog.Any("error", cleanupErr),
			)
		} else if persistedObject {
			slog.Warn("attachment create returned an error after its storage object was persisted in the database; skipping compensation",
				slog.String("attachment_uid", create.UID),
				slog.String("storage_type", create.StorageType.String()),
			)
		}
		return nil, createErr
	}
	if create.MemoID != nil {
		s.SSEHub.publishMemoChanged()
	}

	return convertAttachmentFromStore(attachment), nil
}

func (s *APIService) ListAttachments(ctx context.Context, request *apipb.ListAttachmentsRequest) (*apipb.ListAttachmentsResponse, error) {
	user, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user: %v", err)
	}
	if user == nil {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}

	var limit, offset int
	if request.PageToken != "" {
		var pageToken apipb.PageToken
		if err := unmarshalPageToken(request.PageToken, &pageToken); err != nil {
			return nil, status.Errorf(codes.InvalidArgument, "invalid page token: %v", err)
		}
		limit = normalizePageSize(pageToken.Limit)
		offset = max(int(pageToken.Offset), 0)
	} else {
		limit = normalizePageSize(request.PageSize)
	}

	// Request one extra row so we can tell whether another page exists. The
	// extra row is dropped before returning. An exact full page that is also
	// the last page must not advertise a next page token, since the API
	// contract states the token is empty when there are no more pages.
	limitPlusOne := limit + 1
	findAttachment := &store.FindAttachment{
		Access: newMemoAccessScope(user, true),
		Limit:  &limitPlusOne,
		Offset: &offset,
	}
	// Parse filter if provided
	if request.Filter != "" {
		if err := s.validateAttachmentFilterForUser(ctx, request.Filter, user); err != nil {
			return nil, err
		}
		findAttachment.Filters = append(findAttachment.Filters, request.Filter)
	}

	attachments, err := s.Store.ListAttachments(ctx, findAttachment)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list attachments: %v", err)
	}

	response := &apipb.ListAttachmentsResponse{}

	// Only emit a next page token when we actually fetched the extra row, which
	// proves at least one more result exists.
	if len(attachments) == limitPlusOne {
		attachments = attachments[:limit]
		nextPageToken, err := getPageToken(limit, offset+limit)
		if err != nil {
			return nil, status.Errorf(codes.Internal, "failed to get next page token: %v", err)
		}
		response.NextPageToken = nextPageToken
	}

	for _, attachment := range attachments {
		response.Attachments = append(response.Attachments, convertAttachmentFromStore(attachment))
	}

	return response, nil
}

func (s *APIService) GetAttachment(ctx context.Context, request *apipb.GetAttachmentRequest) (*apipb.Attachment, error) {
	attachmentUID, err := ExtractAttachmentUIDFromName(request.Name)
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid attachment id: %v", err)
	}
	attachment, err := s.Store.GetAttachment(ctx, &store.FindAttachment{UID: &attachmentUID})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get attachment: %v", err)
	}
	if attachment == nil {
		return nil, status.Errorf(codes.NotFound, "attachment not found")
	}

	// Check access permission based on linked memo visibility.
	if err := s.checkAttachmentAccess(ctx, attachment); err != nil {
		return nil, err
	}

	return convertAttachmentFromStore(attachment), nil
}

func (s *APIService) UpdateAttachment(ctx context.Context, request *apipb.UpdateAttachmentRequest) (*apipb.Attachment, error) {
	if request.Attachment == nil {
		return nil, status.Errorf(codes.InvalidArgument, "attachment is required")
	}

	attachmentUID, err := ExtractAttachmentUIDFromName(request.Attachment.Name)
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid attachment id: %v", err)
	}
	if request.UpdateMask == nil || len(request.UpdateMask.Paths) == 0 {
		return nil, status.Errorf(codes.InvalidArgument, "update mask is required")
	}
	user, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user: %v", err)
	}
	if user == nil {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}
	attachment, err := s.Store.GetAttachment(ctx, &store.FindAttachment{UID: &attachmentUID})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get attachment: %v", err)
	}
	if attachment == nil {
		return nil, status.Errorf(codes.NotFound, "attachment not found")
	}
	if !access.CanManageAttachment(user, attachment) {
		return nil, status.Errorf(codes.PermissionDenied, "permission denied")
	}

	update := &store.UpdateAttachment{
		ID:        attachment.ID,
		UpdatedTs: editedUpdatedTs(attachment),
		Policy:    &store.MemoWritePolicy{ActorUserID: user.ID},
	}
	for _, field := range request.UpdateMask.Paths {
		if field == "filename" {
			if !validateFilename(request.Attachment.Filename) {
				return nil, status.Errorf(codes.InvalidArgument, "filename contains invalid characters or format")
			}
			update.Filename = &request.Attachment.Filename
		}
	}

	if err := s.Store.UpdateAttachment(ctx, update); err != nil {
		return nil, mapMemoWriteError(err, "failed to update attachment")
	}
	updatedAttachment, err := s.Store.GetAttachment(ctx, &store.FindAttachment{UID: &attachmentUID})
	if err != nil {
		// The update already committed, and the current memo binding is unknown.
		// Publish conservatively so clients do not retain stale memo state.
		s.SSEHub.publishMemoChanged()
		return nil, status.Errorf(codes.Internal, "attachment was updated but failed to reload: %v", err)
	}
	if updatedAttachment == nil {
		s.SSEHub.publishMemoChanged()
		return nil, status.Error(codes.Internal, "attachment was updated but no longer exists")
	}
	if updatedAttachment.MemoID != nil {
		s.SSEHub.publishMemoChanged()
	}
	return convertAttachmentFromStore(updatedAttachment), nil
}

// editedUpdatedTs is the updated_ts an edit gives the attachment. A memo orders
// its attachments by updated_ts, so a bound one keeps its own and its place; an
// unbound one is stamped, as ListAttachments returns the latest updated first.
func editedUpdatedTs(attachment *store.Attachment) *int64 {
	if attachment.MemoID != nil {
		return nil
	}
	now := time.Now().Unix()
	return &now
}

func (s *APIService) DeleteAttachment(ctx context.Context, request *apipb.DeleteAttachmentRequest) (*emptypb.Empty, error) {
	attachmentUID, err := ExtractAttachmentUIDFromName(request.Name)
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid attachment id: %v", err)
	}
	user, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user: %v", err)
	}
	if user == nil {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}
	attachment, err := s.Store.GetAttachment(ctx, &store.FindAttachment{
		UID: &attachmentUID,
	})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to find attachment: %v", err)
	}
	if attachment == nil {
		return nil, status.Errorf(codes.NotFound, "attachment not found")
	}
	if !access.CanManageAttachment(user, attachment) {
		return nil, status.Errorf(codes.PermissionDenied, "permission denied")
	}
	attachments := []*store.Attachment{attachment}
	if err := s.deleteAttachmentsAtomically(ctx, user, attachments); err != nil {
		return nil, err
	}
	return &emptypb.Empty{}, nil
}

func (s *APIService) BatchDeleteAttachments(ctx context.Context, request *apipb.BatchDeleteAttachmentsRequest) (*emptypb.Empty, error) {
	user, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user: %v", err)
	}
	if user == nil {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}
	if len(request.Names) == 0 {
		return nil, status.Errorf(codes.InvalidArgument, "attachment names are required")
	}
	if len(request.Names) > maxBatchDeleteAttachments {
		return nil, status.Errorf(codes.InvalidArgument, "too many attachment names; max %d", maxBatchDeleteAttachments)
	}

	attachments := make([]*store.Attachment, 0, len(request.Names))
	seen := make(map[string]bool, len(request.Names))
	for _, name := range request.Names {
		if name == "" {
			return nil, status.Errorf(codes.InvalidArgument, "attachment name is required")
		}
		if seen[name] {
			continue
		}
		seen[name] = true

		attachmentUID, err := ExtractAttachmentUIDFromName(name)
		if err != nil {
			return nil, status.Errorf(codes.InvalidArgument, "invalid attachment id: %v", err)
		}
		attachment, err := s.Store.GetAttachment(ctx, &store.FindAttachment{UID: &attachmentUID})
		if err != nil {
			return nil, status.Errorf(codes.Internal, "failed to get attachment: %v", err)
		}
		if attachment == nil {
			return nil, status.Errorf(codes.NotFound, "attachment not found")
		}
		if !access.CanManageAttachment(user, attachment) {
			return nil, status.Errorf(codes.PermissionDenied, "permission denied")
		}
		attachments = append(attachments, attachment)
	}
	expectedMemoContents, err := s.validateAttachmentDeletionPreflight(ctx, user, attachments)
	if err != nil {
		return nil, err
	}
	s.chargeBatch(ctx, len(attachments))
	if err := s.deleteAttachmentsAfterPreflight(ctx, user, attachments, expectedMemoContents); err != nil {
		return nil, err
	}

	return &emptypb.Empty{}, nil
}

func (s *APIService) validateAttachmentDeletionPreflight(ctx context.Context, user *store.User, attachments []*store.Attachment) (map[int32]string, error) {
	deletingUIDs, err := s.validateAttachmentMotionGroupDeletion(ctx, attachments)
	if err != nil {
		return nil, err
	}

	memos := make(map[int32]*store.Memo)
	for _, attachment := range attachments {
		if attachment.MemoID == nil {
			continue
		}
		memo := memos[*attachment.MemoID]
		if memo == nil {
			var err error
			memo, err = s.Store.GetMemo(ctx, &store.FindMemo{ID: attachment.MemoID})
			if err != nil {
				return nil, status.Errorf(codes.Internal, "failed to get attachment memo: %v", err)
			}
			if memo == nil {
				return nil, status.Errorf(codes.FailedPrecondition, "attachment memo no longer exists")
			}
			memos[memo.ID] = memo
		}
		if !access.IsMemoCreatorOrInstanceAdmin(user, memo) {
			return nil, status.Error(codes.PermissionDenied, "permission denied")
		}
	}
	expectedMemoContents := make(map[int32]string, len(memos))
	for _, memo := range memos {
		expectedMemoContents[memo.ID] = memo.Content
		references, err := s.extractManagedAttachmentReferences(memo.Content)
		if err != nil {
			return nil, status.Errorf(codes.FailedPrecondition, "memo contains an invalid managed attachment reference: %v", err)
		}
		for _, reference := range references {
			if _, deleting := deletingUIDs[reference.UID]; deleting {
				return nil, status.Errorf(codes.FailedPrecondition, "attachment %s is referenced by memo content", reference.UID)
			}
		}
	}

	return expectedMemoContents, nil
}

// Callers authorize removal of each attachment before checking group integrity.
func (s *APIService) validateAttachmentMotionGroupDeletion(ctx context.Context, attachments []*store.Attachment) (map[string]struct{}, error) {
	deletingUIDs := make(map[string]struct{}, len(attachments))
	motionGroupsByCreator := make(map[int32]map[string]struct{})
	for _, attachment := range attachments {
		if attachment == nil || attachment.ID <= 0 || attachment.UID == "" {
			return nil, status.Error(codes.InvalidArgument, "invalid attachment")
		}
		deletingUIDs[attachment.UID] = struct{}{}
		if motion := getAttachmentMotionMedia(attachment); motion != nil && motion.GroupId != "" {
			groups := motionGroupsByCreator[attachment.CreatorID]
			if groups == nil {
				groups = make(map[string]struct{})
				motionGroupsByCreator[attachment.CreatorID] = groups
			}
			groups[motion.GroupId] = struct{}{}
		}
	}

	// Group IDs are client-supplied and can repeat across creators. An
	// administrator can select attachments belonging to several creators.
	for creatorID, selectedGroups := range motionGroupsByCreator {
		creatorAttachments, err := s.Store.ListAttachments(ctx, &store.FindAttachment{CreatorID: &creatorID, SkipDefaultLimit: true})
		if err != nil {
			return nil, status.Errorf(codes.Internal, "failed to list motion media group: %v", err)
		}
		for _, candidate := range creatorAttachments {
			motion := getAttachmentMotionMedia(candidate)
			if motion == nil {
				continue
			}
			if _, selectedGroup := selectedGroups[motion.GroupId]; !selectedGroup {
				continue
			}
			if _, deleting := deletingUIDs[candidate.UID]; !deleting {
				return nil, status.Errorf(codes.FailedPrecondition, "motion media group %s must be deleted together", motion.GroupId)
			}
		}
	}
	return deletingUIDs, nil
}

func (s *APIService) deleteAttachmentsAtomically(ctx context.Context, user *store.User, attachments []*store.Attachment) error {
	expectedMemoContents, err := s.validateAttachmentDeletionPreflight(ctx, user, attachments)
	if err != nil {
		return err
	}
	return s.deleteAttachmentsAfterPreflight(ctx, user, attachments, expectedMemoContents)
}

func (s *APIService) deleteAttachmentsAfterPreflight(ctx context.Context, user *store.User, attachments []*store.Attachment, expectedMemoContents map[int32]string) error {
	attachmentIDs := make([]int32, 0, len(attachments))
	for _, attachment := range attachments {
		attachmentIDs = append(attachmentIDs, attachment.ID)
	}
	if err := s.Store.DeleteAttachmentsWithPolicy(ctx, &store.AttachmentDeletionPolicy{
		ActorUserID:          user.ID,
		ExpectedMemoContents: expectedMemoContents,
	}, attachmentIDs); err != nil {
		return mapMemoWriteError(err, "failed to delete attachments")
	}
	if attachmentsIncludeMemo(attachments) {
		s.SSEHub.publishMemoChanged()
	}
	if err := s.cleanupDeletedAttachmentStorage(ctx, attachments); err != nil {
		return status.Errorf(codes.Internal, "attachments were deleted but storage cleanup failed: %v", err)
	}
	return nil
}

func attachmentsIncludeMemo(attachments []*store.Attachment) bool {
	for _, attachment := range attachments {
		if attachment != nil && attachment.MemoID != nil {
			return true
		}
	}
	return false
}

// checkAttachmentAccess verifies the user has permission to access the attachment.
// For unlinked attachments (no memo), only the creator can access.
// For linked attachments, access follows the memo's visibility rules.
func (s *APIService) checkAttachmentAccess(ctx context.Context, attachment *store.Attachment) error {
	// For unlinked attachments, only the creator can access.
	if attachment.MemoID == nil {
		user, err := s.fetchCurrentUser(ctx)
		if err != nil {
			return status.Errorf(codes.Internal, "failed to get current user")
		}
		if user == nil {
			return status.Errorf(codes.Unauthenticated, "user not authenticated")
		}
		if !access.CanManageAttachment(user, attachment) {
			return status.Errorf(codes.PermissionDenied, "permission denied")
		}
		return nil
	}

	// For linked attachments, check memo visibility.
	memo, err := s.Store.GetMemo(ctx, &store.FindMemo{ID: attachment.MemoID})
	if err != nil {
		return status.Errorf(codes.Internal, "failed to get memo: %v", err)
	}
	if memo == nil {
		return status.Errorf(codes.NotFound, "memo not found")
	}

	return s.checkMemoReadAccess(ctx, memo)
}
