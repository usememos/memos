package api

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/pkg/errors"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/usememos/memos/core/memoexport"
	"github.com/usememos/memos/internal/profile"
	"github.com/usememos/memos/internal/random"
	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/provider/storage"
	"github.com/usememos/memos/store"
)

func convertAttachmentFromStore(attachment *store.Attachment) *apipb.Attachment {
	attachmentMessage := &apipb.Attachment{
		Name:          fmt.Sprintf("%s%s", AttachmentNamePrefix, attachment.UID),
		CreateTime:    timestamppb.New(time.Unix(attachment.CreatedTs, 0)),
		Filename:      attachment.Filename,
		Type:          attachment.Type,
		Size:          attachment.Size,
		MotionMedia:   convertMotionMediaFromStore(getAttachmentMotionMedia(attachment)),
		MediaMetadata: convertMediaMetadataFromStore(attachment.Payload.GetMediaMetadata()),
	}
	if attachment.CreatorUsername != nil {
		attachmentMessage.Creator = BuildUserName(*attachment.CreatorUsername)
	}
	if attachment.MemoUID != nil && *attachment.MemoUID != "" {
		memoName := fmt.Sprintf("%s%s", MemoNamePrefix, *attachment.MemoUID)
		attachmentMessage.Memo = &memoName
	}
	// Managed storage is always addressed through the authenticated file route.
	// In particular, never expose an expiring S3 presigned URL as attachment API
	// metadata because it can outlive a memo visibility change.
	if attachment.StorageType == storepb.AttachmentStorageType_EXTERNAL {
		attachmentMessage.ExternalLink = attachment.Reference
	}

	return attachmentMessage
}

// attachmentContextReader stops a long local copy once the request context is
// canceled; io.Copy has no context of its own, unlike the S3 client.
type attachmentContextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r *attachmentContextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(p)
}

// saveAttachmentContent writes content to the default storage and records
// where it went on create. Database storage keeps the bytes on create.Blob.
func saveAttachmentContent(
	ctx context.Context,
	profile *profile.Profile,
	stores *store.Store,
	create *store.Attachment,
	instanceStorageSetting *storepb.InstanceStorageSetting,
	content io.Reader,
) error {
	defaultStorage := store.GetDefaultStorage(instanceStorageSetting)
	if defaultStorage == nil {
		return errors.New("default storage is not configured")
	}

	if defaultStorage.Type == storepb.StorageType_STORAGE_TYPE_LOCAL {
		filepathTemplate := "assets/{timestamp}_{uuid}_{filename}"
		if instanceStorageSetting.FilepathTemplate != "" {
			filepathTemplate = instanceStorageSetting.FilepathTemplate
		}

		internalPath := filepathTemplate
		if !strings.Contains(internalPath, "{filename}") {
			internalPath = filepath.Join(internalPath, "{filename}")
		}
		// A custom template can place {filename} in a directory as well as the basename.
		rendered := replaceFilenameWithPathTemplate(internalPath, "{filename}")
		parts := strings.Split(filepath.ToSlash(rendered), "/")
		filename := storagePathFilename(create.Filename)
		for i, part := range parts {
			if strings.Contains(part, "{filename}") {
				parts[i] = fitLocalAttachmentName(strings.ReplaceAll(part, "{filename}", filename))
			}
		}
		internalPath = strings.Join(parts, "/")

		// Ensure the directory exists.
		osPath := filepath.FromSlash(internalPath)
		templateIsAbs := filepath.IsAbs(osPath)
		if !templateIsAbs {
			osPath = filepath.Join(profile.Data, osPath)
		}
		dir := filepath.Dir(osPath)
		if err := os.MkdirAll(dir, os.ModePerm); err != nil {
			return errors.Wrap(err, "Failed to create directory")
		}
		osPath, err := reserveLocalAttachmentPath(osPath, create.UID)
		if err != nil {
			return errors.Wrap(err, "failed to reserve attachment path")
		}
		finalized := false
		defer func() {
			if !finalized {
				os.Remove(osPath)
			}
		}()
		if templateIsAbs {
			internalPath = filepath.ToSlash(osPath)
		} else {
			relativePath, err := filepath.Rel(profile.Data, osPath)
			if err != nil {
				return errors.Wrap(err, "Failed to get relative path")
			}
			internalPath = filepath.ToSlash(relativePath)
		}

		// Stage in a temp file so partial content never appears at the final path.
		file, err := os.CreateTemp(dir, ".memos-upload-*")
		if err != nil {
			return errors.Wrap(err, "failed to create attachment file")
		}
		defer os.Remove(file.Name())
		defer file.Close()
		if _, err := io.Copy(file, &attachmentContextReader{ctx: ctx, reader: content}); err != nil {
			return errors.Wrap(err, "failed to write attachment file")
		}
		if err := file.Chmod(0644); err != nil {
			return errors.Wrap(err, "failed to set attachment permissions")
		}
		if err := file.Close(); err != nil {
			return errors.Wrap(err, "failed to close attachment file")
		}
		if err := os.Rename(file.Name(), osPath); err != nil {
			return errors.Wrap(err, "failed to finalize attachment file")
		}
		finalized = true
		create.Reference = internalPath
		create.Blob = nil
		create.StorageType = storepb.AttachmentStorageType_LOCAL
	} else if defaultStorage.Type == storepb.StorageType_STORAGE_TYPE_S3 {
		driver, err := stores.StorageDriver(ctx, defaultStorage)
		if err != nil {
			return errors.Wrap(err, "failed to create storage driver")
		}

		// Object keys always use forward slashes, so build them with path, not
		// filepath: on Windows filepath.Join would turn "files/{year}" into
		// "files\2027\name", one flat key instead of a folder.
		filepathTemplate := instanceStorageSetting.FilepathTemplate
		if !strings.Contains(filepathTemplate, "{filename}") {
			filepathTemplate = path.Join(filepathTemplate, "{filename}")
		}
		objectKey := replaceFilenameWithPathTemplate(filepathTemplate, storagePathFilename(create.Filename))
		if !strings.Contains(filepathTemplate, "{uuid}") {
			// PutObject overwrites silently, and two users can pick the same
			// filename in the same second, so a template without a random
			// component gets the attachment UID appended to keep keys unique.
			ext := path.Ext(objectKey)
			objectKey = strings.TrimSuffix(objectKey, ext) + "_" + create.UID + ext
		}
		key, err := driver.UploadObject(ctx, objectKey, create.Type, content)
		if err != nil {
			return errors.Wrap(err, "failed to upload via storage driver")
		}

		// S3 attachments carry no reference; they are served via the authenticated file route.
		create.Blob = nil
		create.StorageType = storepb.AttachmentStorageType_S3
		payload := ensureAttachmentPayload(create.Payload)
		payload.Payload = &storepb.AttachmentPayload_S3Object_{
			S3Object: &storepb.AttachmentPayload_S3Object{
				Key:       key,
				StorageId: defaultStorage.Id,
			},
		}
		create.Payload = payload
	} else {
		blob, err := io.ReadAll(content)
		if err != nil {
			return errors.Wrap(err, "failed to read attachment content")
		}
		create.Blob = blob
	}

	return nil
}

func cleanupSavedAttachmentBlob(
	ctx context.Context,
	stores *store.Store,
	attachment *store.Attachment,
	instanceStorageSetting *storepb.InstanceStorageSetting,
) (bool, error) {
	if attachment == nil || (attachment.StorageType != storepb.AttachmentStorageType_LOCAL && attachment.StorageType != storepb.AttachmentStorageType_S3) {
		return false, nil
	}

	cleanupCtx, cancelCleanup := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	defer cancelCleanup()
	persisted, err := stores.GetAttachment(cleanupCtx, &store.FindAttachment{UID: &attachment.UID})
	if err != nil {
		return false, errors.Wrap(err, "failed to verify attachment create outcome")
	}
	if hasSameManagedStorageObject(persisted, attachment) {
		return true, nil
	}
	return false, stores.DeleteAttachmentStorageWithInstanceSetting(cleanupCtx, attachment, instanceStorageSetting)
}

func hasSameManagedStorageObject(left, right *store.Attachment) bool {
	if left == nil || right == nil || left.StorageType != right.StorageType {
		return false
	}
	switch left.StorageType {
	case storepb.AttachmentStorageType_LOCAL:
		return left.Reference != "" && left.Reference == right.Reference
	case storepb.AttachmentStorageType_S3:
		leftObject, rightObject := left.Payload.GetS3Object(), right.Payload.GetS3Object()

		if leftObject == nil || rightObject == nil {
			return false
		}

		if leftObject.Key == "" || rightObject.Key == "" {
			return false
		}

		return leftObject.Key == rightObject.Key && leftObject.StorageId == rightObject.StorageId
	default:
		return false
	}
}

func (s *APIService) cleanupDeletedAttachmentStorage(ctx context.Context, attachments []*store.Attachment) error {
	var instanceStorageSetting *storepb.InstanceStorageSetting
	var instanceStorageSettingErr error
	if slices.ContainsFunc(attachments, store.AttachmentNeedsInstanceStorageSetting) {
		instanceStorageSetting, instanceStorageSettingErr = s.Store.GetInstanceStorageSetting(ctx)
	}

	var firstErr error
	for _, attachment := range attachments {
		if attachment == nil {
			continue
		}
		var err error
		if instanceStorageSettingErr != nil && store.AttachmentNeedsInstanceStorageSetting(attachment) {
			err = errors.Wrap(instanceStorageSettingErr, "failed to get instance storage setting")
		} else {
			err = s.Store.DeleteAttachmentStorageWithInstanceSetting(ctx, attachment, instanceStorageSetting)
		}
		if err != nil && firstErr == nil {
			firstErr = errors.Wrapf(err, "attachment %d", attachment.ID)
		}
	}
	return firstErr
}

// GetAttachmentBlob reads an attachment from its configured storage.
func (s *APIService) GetAttachmentBlob(ctx context.Context, attachment *store.Attachment) ([]byte, error) {
	content, err := s.openAttachmentContent(ctx, attachment)
	if err != nil {
		return nil, err
	}
	defer content.Close()
	blob, err := io.ReadAll(content)
	if err != nil {
		return nil, errors.Wrap(err, "failed to read attachment content")
	}
	return blob, nil
}

// errAttachmentContentMissing reports an attachment whose content its storage
// no longer holds: the local file, the S3 object or the database row is gone.
// Any other failure to read it, such as a refused or timed-out request, is not
// this error.
var errAttachmentContentMissing = errors.New("attachment content is missing")

// openAttachmentContent streams an attachment from its configured storage.
// Database-backed attachments are re-read with their blob when the caller
// listed them without it. Content that is gone gives errAttachmentContentMissing.
func (s *APIService) openAttachmentContent(ctx context.Context, attachment *store.Attachment) (io.ReadCloser, error) {
	switch attachment.StorageType {
	case storepb.AttachmentStorageType_LOCAL:
		attachmentPath := filepath.FromSlash(attachment.Reference)
		if !filepath.IsAbs(attachmentPath) {
			attachmentPath = filepath.Join(s.Profile.Data, attachmentPath)
		}
		file, err := os.Open(attachmentPath)
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil, errors.Wrap(errAttachmentContentMissing, err.Error())
			}
			return nil, errors.Wrap(err, "failed to open the file")
		}
		return file, nil
	case storepb.AttachmentStorageType_S3:
		driver, s3Object, err := s.Store.ResolveAttachmentS3Driver(ctx, attachment)
		if err != nil {
			return nil, errors.Wrap(err, "failed to resolve S3 attachment driver")
		}
		object, err := driver.GetObjectStream(ctx, s3Object.Key, "")
		if err != nil {
			if errors.Is(err, storage.ErrObjectNotFound) {
				return nil, errors.Wrap(errAttachmentContentMissing, err.Error())
			}
			return nil, errors.Wrap(err, "failed to stream object from S3")
		}
		return object.Body, nil
	default:
		blob := attachment.Blob
		if blob == nil {
			stored, err := s.Store.GetAttachment(ctx, &store.FindAttachment{ID: &attachment.ID, GetBlob: true})
			if err != nil {
				return nil, errors.Wrap(err, "failed to load attachment blob")
			}
			if stored == nil {
				return nil, errors.Wrap(errAttachmentContentMissing, "attachment not found")
			}
			blob = stored.Blob
		}
		return io.NopCloser(bytes.NewReader(blob)), nil
	}
}

var fileKeyPattern = regexp.MustCompile(`\{[a-z]{1,9}\}`)

func replaceFilenameWithPathTemplate(path, filename string) string {
	t := time.Now()
	path = fileKeyPattern.ReplaceAllStringFunc(path, func(s string) string {
		switch s {
		case "{filename}":
			return filename
		case "{timestamp}":
			return fmt.Sprintf("%d", t.Unix())
		case "{year}":
			return fmt.Sprintf("%d", t.Year())
		case "{month}":
			return fmt.Sprintf("%02d", t.Month())
		case "{day}":
			return fmt.Sprintf("%02d", t.Day())
		case "{hour}":
			return fmt.Sprintf("%02d", t.Hour())
		case "{minute}":
			return fmt.Sprintf("%02d", t.Minute())
		case "{second}":
			return fmt.Sprintf("%02d", t.Second())
		case "{uuid}":
			return random.UUID()
		default:
			return s
		}
	})
	return path
}

const maxStorageFilenameBytes = 255

// reserveLocalAttachmentPath claims path for a new attachment by creating it
// exclusively, falling back to the path with the attachment UID appended when
// it is already taken. Creating the file, rather than checking whether it
// exists, makes the claim atomic: two concurrent uploads of the same name can
// no longer both pick the same path and overwrite each other on rename.
func reserveLocalAttachmentPath(path, uid string) (string, error) {
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	if errors.Is(err, os.ErrExist) {
		dir, name := filepath.Split(path)
		ext := filepath.Ext(name)
		path = dir + fitLocalAttachmentName(strings.TrimSuffix(name, ext)+"_"+uid+ext)
		file, err = os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	}
	if err != nil {
		return "", err
	}
	if err := file.Close(); err != nil {
		os.Remove(path)
		return "", err
	}
	return path, nil
}

// storagePathFilename returns the single path segment used to build a storage
// key for filename. Uploads already reject unsafe names; imported legacy
// attachments keep their original filename in the database and map only the
// stored path segment.
func storagePathFilename(filename string) string {
	if validateFilename(filename) {
		return filename
	}
	return memoexport.SafeFilename(filename)
}

// fitLocalAttachmentName bounds one rendered path component. A fresh suffix
// keeps distinct names from sharing a path after truncation.
func fitLocalAttachmentName(name string) string {
	if len(name) <= maxStorageFilenameBytes {
		return name
	}
	suffix := "_" + random.UUID()
	limit := maxStorageFilenameBytes - len(suffix)
	ext := filepath.Ext(name)
	if len(ext) > limit/2 {
		ext = ""
	}
	cut := limit - len(ext)
	for cut > 0 && !utf8.RuneStart(name[cut]) {
		cut--
	}
	return name[:cut] + suffix + ext
}

func validateFilename(filename string) bool {
	// Reject path traversal attempts and make sure no additional directories are created
	if !filepath.IsLocal(filename) || strings.ContainsAny(filename, "/\\") {
		return false
	}

	// Reject filenames starting or ending with spaces or periods
	if strings.HasPrefix(filename, " ") || strings.HasSuffix(filename, " ") ||
		strings.HasPrefix(filename, ".") || strings.HasSuffix(filename, ".") {
		return false
	}

	return true
}

func normalizeMimeType(mimeType string) (string, bool) {
	mimeType = strings.TrimSpace(mimeType)
	if mimeType == "" || len(mimeType) > 255 {
		return "", false
	}

	mediaType, _, err := mime.ParseMediaType(mimeType)
	if err != nil || mediaType == "" || len(mediaType) > 255 {
		return "", false
	}

	return mediaType, true
}
