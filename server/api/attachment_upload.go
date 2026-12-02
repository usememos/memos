package api

import (
	"context"
	"io"
	"os"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"

	"github.com/usememos/memos/internal/ratelimit"
	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/store"
)

const (
	attachmentUploadMetadataLimit = 64 << 10
	attachmentUploadTempPrefix    = ".memos-rpc-upload-"
	attachmentUploadProcedure     = "/memos.api.AttachmentService/UploadAttachment"
)

// attachmentUploadState is what an attachment upload carries besides its
// bytes. Only Attachment is an API resource.
type attachmentUploadState struct {
	metadata *apipb.Attachment
	uid      string
	// replace is set when the upload replaces the content of the existing
	// attachment uid instead of creating it.
	replace bool
	// editSessionHash binds a replacement to the editor that started it.
	editSessionHash string
	// replaceCommitted is set once the replacement's row update committed, so
	// a retried finish never applies this upload over a newer replacement.
	replaceCommitted bool
	// replacedLeftover is the attachment as it was before a committed
	// replacement whose reload failed: its file still waits to be deleted.
	replacedLeftover  *store.Attachment
	finalizeAttempted bool
}

type (
	attachmentUpload  = uploadSession[attachmentUploadState]
	attachmentUploads = uploadSessions[attachmentUploadState]
)

// UploadAttachment accepts bounded unary chunks. A call carrying a spec opens
// a new upload; a call carrying an upload ID continues one. Either kind may
// write data and finalize.
func (s *APIService) UploadAttachment(ctx context.Context, request *apipb.UploadAttachmentRequest) (*apipb.UploadAttachmentResponse, error) {
	user, err := s.requireCurrentSpaceUser(ctx)
	if err != nil {
		return nil, err
	}
	if len(request.Data) > uploadChunkSize {
		return nil, status.Errorf(codes.ResourceExhausted, "upload chunk exceeds the limit")
	}
	var id string
	var upload *attachmentUpload
	switch u := request.Upload.(type) {
	case *apipb.UploadAttachmentRequest_Spec:
		if err := s.throttleAndCharge(ratelimit.ScopeUploadUser, userKey(user.ID), 1); err != nil {
			return nil, err
		}
		id, upload, err = s.startAttachmentUpload(ctx, request, u.Spec, user.ID)
		if err != nil {
			return nil, err
		}
		upload.mu.Lock()
	case *apipb.UploadAttachmentRequest_UploadId:
		id = u.UploadId
		upload, err = s.attachmentUploads.resume(id, user.ID)
		if err != nil {
			return nil, err
		}
	default:
		return nil, status.Errorf(codes.InvalidArgument, "spec or upload_id is required")
	}
	defer upload.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, status.FromContextError(err).Err()
	}
	if err := upload.write(request.WriteOffset, request.Data, request.FinishWrite); err != nil {
		return nil, err
	}
	var attachment *apipb.Attachment
	if upload.complete {
		// Recheck access and existence; a completed upload must not resurrect a
		// deleted attachment or disclose metadata after access is revoked.
		attachment, err = s.GetAttachment(ctx, &apipb.GetAttachmentRequest{Name: "attachments/" + upload.state.uid})
	} else if request.FinishWrite {
		if upload.committedSize != upload.totalSize {
			return nil, status.Errorf(codes.FailedPrecondition, "upload is incomplete")
		}
		attachment, err = s.finishAttachmentUpload(ctx, upload)
		if err == nil {
			upload.complete = true
			os.Remove(upload.path)
		} else if isQuotaExceeded(err) {
			// A refused upload cannot succeed by retrying the finish: drop its
			// bytes and revoke it, so nothing of it stays stored.
			os.Remove(upload.path)
			upload.expireTime = time.Time{}
		}
	}
	if err != nil {
		return nil, err
	}
	upload.expireTime = time.Now().Add(uploadTTL)
	return &apipb.UploadAttachmentResponse{
		UploadId: id, CommittedSize: upload.committedSize, Attachment: attachment, MaxChunkSize: uploadChunkSize,
	}, nil
}

// startAttachmentUpload validates the spec and registers a new upload. Every
// check that can fail on the accompanying data runs first, so a rejected call
// never leaves an orphaned upload behind.
func (s *APIService) startAttachmentUpload(ctx context.Context, request *apipb.UploadAttachmentRequest, spec *apipb.UploadAttachmentSpec, ownerID int32) (string, *attachmentUpload, error) {
	if spec.Attachment == nil {
		return "", nil, status.Errorf(codes.InvalidArgument, "spec.attachment is required")
	}
	if len(spec.Attachment.Content) != 0 {
		return "", nil, status.Errorf(codes.InvalidArgument, "spec.attachment.content must be empty; send file bytes in data")
	}
	if proto.Size(spec) > attachmentUploadMetadataLimit || spec.TotalSize < 0 {
		return "", nil, status.Errorf(codes.InvalidArgument, "invalid attachment metadata or total_size")
	}
	if request.WriteOffset != 0 {
		return "", nil, status.Errorf(codes.OutOfRange, "write_offset must be 0 for a new upload")
	}
	if int64(len(request.Data)) > spec.TotalSize {
		return "", nil, status.Errorf(codes.InvalidArgument, "data exceeds total_size")
	}
	var editSessionHash string
	if sessionID := spec.GetEditSessionId(); sessionID != "" {
		if spec.ReplaceAttachment == "" {
			return "", nil, status.Error(codes.InvalidArgument, "edit_session_id requires replace_attachment")
		}
		var err error
		editSessionHash, err = memoEditSessionHash(ownerID, sessionID)
		if err != nil {
			return "", nil, err
		}
	}
	var replaced *store.Attachment
	if spec.ReplaceAttachment != "" {
		if err := validateReplaceSpec(spec); err != nil {
			return "", nil, err
		}
		target, _, err := s.findReplaceableAttachment(ctx, spec.ReplaceAttachment)
		if err != nil {
			return "", nil, err
		}
		if err := s.checkReplaceQuota(ctx, target.CreatorID, spec.TotalSize, target.Size); err != nil {
			return "", nil, err
		}
		replaced = target
	} else if err := s.checkUploadQuota(ctx, ownerID, spec.TotalSize); err != nil {
		return "", nil, err
	}
	// Validate before allocating a temporary file. Keep the original MIME type
	// so an omitted type can be sniffed from real bytes at finalization.
	metadata := proto.CloneOf(spec.Attachment)
	validationMetadata := proto.CloneOf(metadata)
	if validationMetadata.Type == "" {
		// Type-dependent metadata validation must wait for content sniffing.
		validationMetadata.MediaMetadata = nil
	}
	create, err := s.prepareAttachment(ctx, &apipb.CreateAttachmentRequest{Attachment: validationMetadata, AttachmentId: spec.AttachmentId})
	if err != nil {
		return "", nil, err
	}
	state := attachmentUploadState{metadata: metadata, uid: create.UID, editSessionHash: editSessionHash}
	if replaced != nil {
		state.uid, state.replace = replaced.UID, true
	}
	return s.attachmentUploads.create(s.Profile.Data, attachmentUploadTempPrefix, ownerID, spec.TotalSize, state)
}

func (s *APIService) finishAttachmentUpload(ctx context.Context, upload *attachmentUpload) (*apipb.Attachment, error) {
	if upload.state.replace {
		return s.finishAttachmentReplace(ctx, upload)
	}
	if upload.state.finalizeAttempted {
		// A database operation may commit before returning an error. Resolve that
		// outcome before saving another object under the upload's stable UID.
		persisted, err := s.Store.GetAttachment(ctx, &store.FindAttachment{UID: &upload.state.uid})
		if err != nil {
			return nil, status.Errorf(codes.Internal, "failed to resolve previous finalization: %v", err)
		}
		if persisted != nil {
			if persisted.CreatorID != upload.ownerID {
				return nil, status.Errorf(codes.AlreadyExists, "attachment ID already exists")
			}
			return s.GetAttachment(ctx, &apipb.GetAttachmentRequest{Name: "attachments/" + upload.state.uid})
		}
	}
	// Check again at finish: the limits may have changed, and other uploads
	// of the same user may have finished since this one started.
	if err := s.checkUploadQuota(ctx, upload.ownerID, upload.totalSize); err != nil {
		return nil, err
	}
	setting, err := s.Store.GetInstanceStorageSetting(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get storage setting: %v", err)
	}
	file, err := os.Open(upload.path)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to open upload file: %v", err)
	}
	defer file.Close()
	metadata := proto.CloneOf(upload.state.metadata)
	metadata.Content = make([]byte, min(upload.totalSize, 512))
	if _, err := io.ReadFull(file, metadata.Content); err != nil {
		return nil, status.Errorf(codes.Internal, "failed to read attachment header: %v", err)
	}
	// Revalidate memo permissions and media metadata with the actual MIME type.
	create, err := s.prepareAttachment(ctx, &apipb.CreateAttachmentRequest{Attachment: metadata, AttachmentId: upload.state.uid})
	if err != nil {
		return nil, err
	}
	create.Size = upload.totalSize
	upload.state.finalizeAttempted = true
	return s.processAndSaveAttachment(ctx, create, setting, file)
}
