package fileserver

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/disintegration/imaging"
	"github.com/pkg/errors"
	"golang.org/x/sync/semaphore"

	"github.com/usememos/memos/core/access"
	"github.com/usememos/memos/internal/httphandler"
	"github.com/usememos/memos/internal/imagelimit"
	"github.com/usememos/memos/internal/jpegicc"
	"github.com/usememos/memos/internal/motionphoto"
	"github.com/usememos/memos/internal/profile"
	"github.com/usememos/memos/internal/ratelimit"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/provider/storage"
	"github.com/usememos/memos/server/auth"
	"github.com/usememos/memos/store"
)

// Constants for file serving configuration.
const (
	// thumbnailCacheFolder is the folder name where thumbnail images are stored.
	thumbnailCacheFolder = ".thumbnail_cache"

	// motionCacheFolder is the folder name where extracted motion clips are stored.
	motionCacheFolder = ".motion_cache"

	// thumbnailMaxSize is the maximum dimension (width or height) for thumbnails.
	thumbnailMaxSize = 600

	// thumbnailMetadataProbeSize is the maximum number of original image bytes inspected
	// before thumbnail generation to detect metadata that the JPEG thumbnail pipeline cannot preserve.
	thumbnailMetadataProbeSize = 1 << 20

	// maxConcurrentThumbnails limits concurrent thumbnail generation to prevent memory exhaustion.
	maxConcurrentThumbnails = 3

	// thumbnailFailedMarkerSuffix names the empty file left next to a
	// thumbnail that could not be generated, so an image that fails to decode
	// is not decoded again on every request.
	thumbnailFailedMarkerSuffix = ".failed"

	// cacheMaxAge is the max-age value for Cache-Control headers (1 hour).
	cacheMaxAge = "public, max-age=3600"

	publicAttachmentCacheControl  = "public, no-cache"
	privateAttachmentCacheControl = "private, no-store"
)

// xssUnsafeTypes contains MIME types that could execute scripts if served directly.
// These are served as application/octet-stream to prevent XSS attacks.
var xssUnsafeTypes = map[string]bool{
	"text/html":                true,
	"text/javascript":          true,
	"application/javascript":   true,
	"application/x-javascript": true,
	"text/xml":                 true,
	"application/xml":          true,
	"application/xhtml+xml":    true,
}

// thumbnailSupportedTypes contains image MIME types that support thumbnail generation.
var thumbnailSupportedTypes = map[string]bool{
	"image/png":  true,
	"image/jpeg": true,
	"image/jpg":  true,
	"image/heic": true,
	"image/heif": true,
	"image/webp": true,
}

// avatarAllowedTypes contains MIME types allowed for user avatars.
var avatarAllowedTypes = map[string]bool{
	"image/png":  true,
	"image/jpeg": true,
	"image/jpg":  true,
	"image/gif":  true,
	"image/webp": true,
	"image/heic": true,
	"image/heif": true,
}

var errUseOriginalForThumbnail = errors.New("serve original image instead of metadata-stripping thumbnail")

// errThumbnailUnsupported marks an image the server will never thumbnail:
// one whose declared size exceeds the decode bound or whose bytes do not
// decode. Only these failures are remembered; a storage read error is
// transient and must be retried.
var errThumbnailUnsupported = errors.New("image cannot be thumbnailed")

// dataURIRegex parses data URI format: data:image/png;base64,iVBORw0KGgo...
var dataURIRegex = regexp.MustCompile(`^data:(?P<type>[^;]+);base64,(?P<base64>.+)`)

// FileServerService handles HTTP file serving with proper range request support.
type FileServerService struct {
	Profile       *profile.Profile
	Store         *store.Store
	authenticator *auth.Authenticator

	// MemoExporter writes memo export archives; nil disables the export route.
	MemoExporter MemoExporter
	// RateLimiter bounds export requests; nil disables the limit.
	RateLimiter ratelimit.Limiter

	// thumbnailSemaphore limits concurrent thumbnail generation.
	thumbnailSemaphore *semaphore.Weighted
	// memoExportSemaphore admits one export at a time.
	memoExportSemaphore *semaphore.Weighted
}

// NewFileServerService creates a new file server service.
func NewFileServerService(profile *profile.Profile, store *store.Store, secret string) *FileServerService {
	return &FileServerService{
		Profile:             profile,
		Store:               store,
		authenticator:       auth.NewAuthenticator(store, secret),
		thumbnailSemaphore:  semaphore.NewWeighted(maxConcurrentThumbnails),
		memoExportSemaphore: semaphore.NewWeighted(1),
	}
}

// RegisterRoutes registers HTTP file serving routes.
func (s *FileServerService) RegisterRoutes(mux *http.ServeMux, fallback http.Handler) {
	mux.Handle("/file/attachments/{uid}", httphandler.GET(httphandler.Func(s.serveAttachmentFile), fallback))
	mux.Handle("/file/attachments/{uid}/{filename}", httphandler.GET(httphandler.Func(s.serveAttachmentFile), fallback))
	mux.Handle("/file/users/{identifier}/avatar", httphandler.GET(httphandler.Func(s.serveUserAvatar), fallback))
	// A method pattern so that HEAD is served too: the web client sends a HEAD
	// preflight before it hands the download to the browser.
	mux.Handle("GET "+memoExportRoute, httphandler.Func(s.serveMemoExport))
}

// =============================================================================
// HTTP Handlers
// =============================================================================

// serveAttachmentFile serves attachment binary content using native HTTP.
func (s *FileServerService) serveAttachmentFile(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	w.Header().Set("Cache-Control", privateAttachmentCacheControl)
	uid := r.PathValue("uid")
	wantThumbnail := r.URL.Query().Get("thumbnail") == "true"
	wantMotion := r.URL.Query().Get("motion") == "true"

	// Authorize on metadata alone. Database-stored bytes are loaded only
	// after the read is permitted, so an unauthorized request never pulls a
	// blob out of the database.
	attachment, err := s.Store.GetAttachment(ctx, &store.FindAttachment{UID: &uid})
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to get attachment", Cause: err}
	}
	if attachment == nil {
		return &httphandler.Error{Code: http.StatusNotFound, Message: "attachment not found"}
	}

	readClass, err := s.checkAttachmentPermission(ctx, r, attachment)
	if err != nil {
		return err
	}
	if readClass == access.MemoReadClassPublic {
		w.Header().Set("Cache-Control", publicAttachmentCacheControl)
	}
	// External attachments carry no blob; their reference is the upstream URL
	// the content lives at, so they are answered with a redirect.
	if attachment.StorageType == storepb.AttachmentStorageType_EXTERNAL {
		return serveExternalAttachment(w, r, attachment)
	}
	if attachment.StorageType != storepb.AttachmentStorageType_LOCAL && attachment.StorageType != storepb.AttachmentStorageType_S3 {
		attachment, err = s.Store.GetAttachment(ctx, &store.FindAttachment{ID: &attachment.ID, GetBlob: true})
		if err != nil {
			return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to get attachment", Cause: err}
		}
		if attachment == nil {
			return &httphandler.Error{Code: http.StatusNotFound, Message: "attachment not found"}
		}
	}

	if wantMotion {
		return s.serveMotionClip(w, r, attachment)
	}

	contentType := sanitizeContentType(attachment.Type)

	// Stream video/audio to avoid loading entire file into memory.
	if isMediaType(attachment.Type) {
		return s.serveMediaStream(w, r, attachment, contentType)
	}

	return s.serveStaticFile(w, r, attachment, contentType, wantThumbnail)
}

// serveUserAvatar serves user avatar images.
func (s *FileServerService) serveUserAvatar(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()

	allowAnonymous, err := s.Store.AllowsAnonymousAccess(ctx)
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to get instance access policy", Cause: err}
	}
	cacheControl := cacheMaxAge
	// On a private instance, avatars are not exposed to anonymous visitors; a
	// valid session, access token, or PAT is required.
	if !allowAnonymous {
		cacheControl = privateAttachmentCacheControl
		viewer, err := s.getCurrentUser(ctx, r)
		if err != nil {
			return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to get current user", Cause: err}
		}
		if viewer == nil {
			return &httphandler.Error{Code: http.StatusUnauthorized, Message: "unauthorized access"}
		}
	}

	identifier, err := identifierPathValue(r)
	if err != nil {
		return err
	}

	user, err := s.Store.GetUser(ctx, &store.FindUser{Username: &identifier})
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to get user", Cause: err}
	}
	if user == nil {
		return &httphandler.Error{Code: http.StatusNotFound, Message: "user not found"}
	}
	if user.AvatarURL == "" {
		return &httphandler.Error{Code: http.StatusNotFound, Message: "avatar not found"}
	}

	imageType, imageData, err := parseDataURI(user.AvatarURL)
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to parse avatar data", Cause: err}
	}

	if !avatarAllowedTypes[imageType] {
		return &httphandler.Error{Code: http.StatusBadRequest, Message: "invalid avatar image type"}
	}

	setSecurityHeaders(w)
	w.Header().Set("Cache-Control", cacheControl)

	return httphandler.Blob(w, http.StatusOK, imageType, imageData)
}

// =============================================================================
// File Serving Methods
// =============================================================================

// serveExternalAttachment redirects the client to an external attachment's
// recorded URL. External rows carry no blob, so there is nothing to stream or
// thumbnail locally; only http(s) targets are redirected so a malformed or
// hostile reference cannot turn the file route into an open redirector for
// other schemes.
func serveExternalAttachment(w http.ResponseWriter, r *http.Request, attachment *store.Attachment) error {
	target, err := url.Parse(attachment.Reference)
	if err != nil || target.Hostname() == "" || (target.Scheme != "http" && target.Scheme != "https") {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "attachment has no servable external URL"}
	}
	setSecurityHeaders(w)
	http.Redirect(w, r, attachment.Reference, http.StatusFound)
	return nil
}

// serveMediaStream serves video/audio files using streaming to avoid memory exhaustion.
func (s *FileServerService) serveMediaStream(w http.ResponseWriter, r *http.Request, attachment *store.Attachment, contentType string) error {
	setSecurityHeaders(w)
	setMediaHeaders(w, contentType, attachment.Type)

	switch attachment.StorageType {
	case storepb.AttachmentStorageType_LOCAL:
		return s.serveLocalFile(w, r, attachment)

	case storepb.AttachmentStorageType_S3:
		return s.streamS3Object(w, r, attachment, contentType)

	default:
		// Database storage fallback. Clients revalidate against a hash of the
		// content: updated_ts is the attachment's place in its memo, not a
		// content version, so it is not sent as Last-Modified.
		sum := sha256.Sum256(attachment.Blob)
		w.Header().Set("ETag", `"`+hex.EncodeToString(sum[:])+`"`)
		http.ServeContent(w, r, attachment.Filename, time.Time{}, bytes.NewReader(attachment.Blob))
		return nil
	}
}

// serveStaticFile serves non-streaming files (images, documents, etc.).
func (s *FileServerService) serveStaticFile(w http.ResponseWriter, r *http.Request, attachment *store.Attachment, contentType string, wantThumbnail bool) error {
	// Generate thumbnail for supported image types.
	if wantThumbnail && thumbnailSupportedTypes[attachment.Type] {
		if thumbnailBlob, err := s.getOrGenerateThumbnail(r.Context(), attachment); err != nil {
			if !errors.Is(err, errUseOriginalForThumbnail) {
				slog.Warn("failed to get thumbnail", "error", err)
			}
		} else {
			thumbnailType := http.DetectContentType(thumbnailBlob)
			setSecurityHeaders(w)
			setMediaHeaders(w, thumbnailType, attachment.Type)
			return httphandler.Blob(w, http.StatusOK, thumbnailType, thumbnailBlob)
		}
	}

	setSecurityHeaders(w)
	setMediaHeaders(w, contentType, attachment.Type)

	// Force download for non-media files to prevent XSS execution.
	if !strings.HasPrefix(contentType, "image/") && contentType != "application/pdf" {
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": attachment.Filename}))
	}

	switch attachment.StorageType {
	case storepb.AttachmentStorageType_LOCAL:
		return s.serveLocalFile(w, r, attachment)
	case storepb.AttachmentStorageType_S3:
		return s.streamS3Object(w, r, attachment, contentType)
	default:
		return httphandler.Blob(w, http.StatusOK, contentType, attachment.Blob)
	}
}

// =============================================================================
// Storage Operations
// =============================================================================

// getAttachmentBlob retrieves the binary content of an attachment from storage.
func (s *FileServerService) getAttachmentBlob(ctx context.Context, attachment *store.Attachment) ([]byte, error) {
	reader, err := s.getAttachmentReader(ctx, attachment)
	if err != nil {
		return nil, err
	}
	defer reader.Close()

	blob, err := io.ReadAll(reader)
	if err != nil {
		return nil, errors.Wrap(err, "failed to read attachment content")
	}
	return blob, nil
}

// getAttachmentReader returns a reader for streaming attachment content.
func (s *FileServerService) getAttachmentReader(ctx context.Context, attachment *store.Attachment) (io.ReadCloser, error) {
	switch attachment.StorageType {
	case storepb.AttachmentStorageType_LOCAL:
		file, err := os.Open(s.resolveLocalPath(attachment.Reference))
		if err != nil {
			if os.IsNotExist(err) {
				return nil, errors.Wrap(err, "file not found")
			}
			return nil, errors.Wrap(err, "failed to open file")
		}
		return file, nil

	case storepb.AttachmentStorageType_S3:
		driver, s3Object, err := s.Store.ResolveAttachmentS3Driver(ctx, attachment)
		if err != nil {
			return nil, err
		}
		object, err := driver.GetObjectStream(ctx, s3Object.Key, "")
		if err != nil {
			return nil, errors.Wrap(err, "failed to stream from S3")
		}
		return object.Body, nil

	default:
		return io.NopCloser(bytes.NewReader(attachment.Blob)), nil
	}
}

// resolveLocalPath converts a storage reference to an absolute file path.
func (s *FileServerService) resolveLocalPath(reference string) string {
	filePath := filepath.FromSlash(reference)
	if !filepath.IsAbs(filePath) {
		filePath = filepath.Join(s.Profile.Data, filePath)
	}
	return filePath
}

// serveLocalFile serves an attachment stored on disk. A file that is gone
// answers with the JSON error envelope like every other storage failure,
// instead of the plain-text page net/http would write for it.
func (s *FileServerService) serveLocalFile(w http.ResponseWriter, r *http.Request, attachment *store.Attachment) error {
	path := s.resolveLocalPath(attachment.Reference)
	file, err := os.Open(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return &httphandler.Error{Code: http.StatusNotFound, Message: "attachment file not found", Cause: err}
		}
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to read attachment file", Cause: err}
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to read attachment file", Cause: err}
	}
	if info.IsDir() {
		return &httphandler.Error{Code: http.StatusNotFound, Message: "attachment file not found"}
	}
	http.ServeContent(w, r, attachment.Filename, info.ModTime(), file)
	return nil
}

// streamS3Object streams S3 content through the server, forwarding a supported
// single Range so media players and document viewers can seek without a direct
// S3 URL. Multipart ranges are ignored and served as a complete response
// because S3 does not support multipart range responses.
func (s *FileServerService) streamS3Object(w http.ResponseWriter, r *http.Request, attachment *store.Attachment, contentType string) error {
	ctx := r.Context()
	driver, s3Object, err := s.Store.ResolveAttachmentS3Driver(ctx, attachment)
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to resolve S3 attachment driver", Cause: err}
	}

	object, err := driver.GetObjectStream(ctx, s3Object.Key, singleRangeHeader(r.Header))
	if err != nil {
		if errors.Is(err, storage.ErrRangeNotSatisfiable) {
			h := w.Header()
			h.Set("Accept-Ranges", "bytes")
			var rangeErr *storage.RangeNotSatisfiableError
			if errors.As(err, &rangeErr) && rangeErr.ContentRange != "" {
				h.Set("Content-Range", rangeErr.ContentRange)
			}
			return &httphandler.Error{Code: http.StatusRequestedRangeNotSatisfiable, Message: "requested range not satisfiable"}
		}
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to stream from S3", Cause: err}
	}
	defer object.Body.Close()

	h := w.Header()
	h.Set("Accept-Ranges", "bytes")
	if object.ContentLength >= 0 {
		h.Set("Content-Length", strconv.FormatInt(object.ContentLength, 10))
	}
	status := http.StatusOK
	if object.ContentRange != "" {
		h.Set("Content-Range", object.ContentRange)
		status = http.StatusPartialContent
	}
	w.Header().Set("Content-Type", contentType)
	w.WriteHeader(status)
	_, err = io.Copy(w, object.Body)
	return err
}

// singleRangeHeader returns a Range value only when it contains one range.
// Ignoring unsupported Range requests is permitted by HTTP and lets the caller
// send the complete representation instead of relaying a request S3 rejects.
func singleRangeHeader(header http.Header) string {
	values := header.Values("Range")
	if len(values) != 1 || strings.Contains(values[0], ",") {
		return ""
	}
	unit, ranges, ok := strings.Cut(values[0], "=")
	if !ok || !strings.EqualFold(strings.TrimSpace(unit), "bytes") || strings.TrimSpace(ranges) == "" {
		return ""
	}
	return values[0]
}

// =============================================================================
// Thumbnail Generation
// =============================================================================

// getOrGenerateThumbnail returns the thumbnail image of the attachment.
// Uses semaphore to limit concurrent thumbnail generation and prevent memory exhaustion.
func (s *FileServerService) getOrGenerateThumbnail(ctx context.Context, attachment *store.Attachment) ([]byte, error) {
	thumbnailPath, err := s.getThumbnailPath(attachment)
	if err != nil {
		return nil, err
	}

	// Fast path: return cached thumbnail if exists.
	if blob, err := os.ReadFile(thumbnailPath); err == nil {
		return blob, nil
	}
	if _, err := os.Stat(thumbnailPath + thumbnailFailedMarkerSuffix); err == nil {
		return nil, errUseOriginalForThumbnail
	}

	colorProfile, useOriginal, err := s.probeThumbnailSource(ctx, attachment)
	if err != nil {
		return nil, err
	}
	if useOriginal {
		return nil, errUseOriginalForThumbnail
	}

	// Acquire semaphore to limit concurrent generation.
	if err := s.thumbnailSemaphore.Acquire(ctx, 1); err != nil {
		return nil, errors.Wrap(err, "failed to acquire semaphore")
	}
	defer s.thumbnailSemaphore.Release(1)

	// Double-check after acquiring semaphore (another goroutine may have generated it).
	if blob, err := os.ReadFile(thumbnailPath); err == nil {
		return blob, nil
	}
	if _, err := os.Stat(thumbnailPath + thumbnailFailedMarkerSuffix); err == nil {
		return nil, errUseOriginalForThumbnail
	}

	blob, err := s.generateThumbnail(ctx, attachment, colorProfile, thumbnailPath)
	if errors.Is(err, errThumbnailUnsupported) && ctx.Err() == nil {
		// Remember the verdict so the next request serves the original
		// without decoding again. A canceled request is not a verdict on the
		// image. The marker is removed with the attachment's other derived
		// caches.
		if markerErr := os.WriteFile(thumbnailPath+thumbnailFailedMarkerSuffix, nil, 0644); markerErr != nil {
			slog.Warn("failed to record thumbnail failure", "error", markerErr)
		}
	}
	return blob, err
}

// getThumbnailPath returns the file path for a cached thumbnail.
func (s *FileServerService) getThumbnailPath(attachment *store.Attachment) (string, error) {
	cacheFolder := filepath.Join(s.Profile.Data, thumbnailCacheFolder)
	if err := os.MkdirAll(cacheFolder, os.ModePerm); err != nil {
		return "", errors.Wrap(err, "failed to create thumbnail cache folder")
	}
	filename := fmt.Sprintf("%s.v3", attachment.UID)
	return filepath.Join(cacheFolder, filename), nil
}

// probeThumbnailSource reports whether to serve the original because a thumbnail
// would lose metadata that its colors depend on. The color profile of a JPEG is
// not a reason: it is returned, for generateThumbnail to add to the thumbnail.
func (s *FileServerService) probeThumbnailSource(ctx context.Context, attachment *store.Attachment) (colorProfile []byte, useOriginal bool, err error) {
	if attachment.Type == "image/heic" || attachment.Type == "image/heif" {
		return nil, true, nil
	}

	if attachment.Type != "image/jpeg" && attachment.Type != "image/jpg" && attachment.Type != "image/png" && attachment.Type != "image/webp" {
		return nil, false, nil
	}

	reader, err := s.getAttachmentReader(ctx, attachment)
	if err != nil {
		return nil, false, errors.Wrap(err, "failed to open image for metadata probe")
	}
	defer reader.Close()

	probe, err := io.ReadAll(io.LimitReader(reader, thumbnailMetadataProbeSize))
	if err != nil {
		return nil, false, errors.Wrap(err, "failed to read image metadata probe")
	}

	// The profile can come after the probe, behind other metadata.
	colorProfile = jpegicc.Extract(io.MultiReader(bytes.NewReader(probe), reader))
	return colorProfile, hasThumbnailSensitiveMetadata(bytes.Replace(probe, colorProfile, nil, 1)), nil
}

func hasThumbnailSensitiveMetadata(data []byte) bool {
	for _, marker := range [][]byte{
		[]byte("ICC_PROFILE"),
		[]byte("iCCP"),
		[]byte("ICCP"),
		[]byte("cICP"),
		[]byte("mDCv"),
		[]byte("cLLi"),
	} {
		if bytes.Contains(data, marker) {
			return true
		}
	}

	lowerData := strings.ToLower(string(data))
	for _, marker := range []string{
		"hdrgm:",
		"hdr gain map",
		"hdrgainmap",
		"gainmap",
		"ultrahdr",
		"adobe:hdrgainmap",
		"aux:hdr",
		"auxiliaryimagetype",
		"display p3",
		"display-p3",
		"rec.2020",
		"bt.2020",
		"arib-std-b67",
		"smpte st 2084",
	} {
		if strings.Contains(lowerData, marker) {
			return true
		}
	}

	return false
}

// generateThumbnail creates a new thumbnail and saves it to disk. The color
// profile is the one probeThumbnailSource found, if any.
func (s *FileServerService) generateThumbnail(ctx context.Context, attachment *store.Attachment, colorProfile []byte, thumbnailPath string) ([]byte, error) {
	// Bound the decode before paying for it: the pixel count is read from
	// the header, and the upload path only enforces it for the formats it
	// re-encodes, so a stored image may still declare far more pixels than
	// the server is willing to allocate.
	if err := s.checkThumbnailSourceBounds(ctx, attachment); err != nil {
		return nil, err
	}

	reader, err := s.getAttachmentReader(ctx, attachment)
	if err != nil {
		return nil, errors.Wrap(err, "failed to get attachment reader")
	}
	defer reader.Close()

	img, err := imaging.Decode(reader, imaging.AutoOrientation(true))
	if err != nil {
		return nil, errors.Wrapf(errThumbnailUnsupported, "failed to decode image: %v", err)
	}

	width, height := img.Bounds().Dx(), img.Bounds().Dy()
	thumbnailWidth, thumbnailHeight := calculateThumbnailDimensions(width, height)

	thumbnailImage := imaging.Resize(img, thumbnailWidth, thumbnailHeight, imaging.Lanczos)

	// JPEG has no transparency and would show it as black.
	format := imaging.JPEG
	if !thumbnailImage.Opaque() {
		format = imaging.PNG
	}
	var buf bytes.Buffer
	if err := imaging.Encode(&buf, thumbnailImage, format, imaging.JPEGQuality(90)); err != nil {
		return nil, errors.Wrap(err, "failed to encode thumbnail")
	}
	blob := buf.Bytes()
	if format == imaging.JPEG {
		blob = jpegicc.Insert(blob, colorProfile)
	}
	if err := writeCacheFile(thumbnailPath, blob); err != nil {
		return nil, errors.Wrap(err, "failed to save thumbnail")
	}

	return blob, nil
}

// checkThumbnailSourceBounds reads the image header and refuses images whose
// declared dimensions exceed the decode budget.
func (s *FileServerService) checkThumbnailSourceBounds(ctx context.Context, attachment *store.Attachment) error {
	reader, err := s.getAttachmentReader(ctx, attachment)
	if err != nil {
		return errors.Wrap(err, "failed to open image for size probe")
	}
	defer reader.Close()
	if err := imagelimit.CheckReader(reader); err != nil {
		return errors.Wrapf(errThumbnailUnsupported, "thumbnail source exceeds decode bounds: %v", err)
	}
	return nil
}

// calculateThumbnailDimensions calculates the target dimensions for a thumbnail.
// The largest dimension is constrained to thumbnailMaxSize while maintaining aspect ratio.
// Small images are not enlarged.
func calculateThumbnailDimensions(width, height int) (int, int) {
	if max(width, height) <= thumbnailMaxSize {
		return width, height
	}
	if width >= height {
		return thumbnailMaxSize, 0 // Landscape: constrain width.
	}
	return 0, thumbnailMaxSize // Portrait: constrain height.
}

func (s *FileServerService) serveMotionClip(w http.ResponseWriter, r *http.Request, attachment *store.Attachment) error {
	motionMedia := attachment.Payload.GetMotionMedia()
	if motionMedia == nil || motionMedia.Family != storepb.MotionMediaFamily_ANDROID_MOTION_PHOTO || !motionMedia.HasEmbeddedVideo {
		return &httphandler.Error{Code: http.StatusBadRequest, Message: "attachment does not have motion clip"}
	}

	clipBlob, err := s.getOrExtractMotionClip(r.Context(), attachment)
	if err != nil {
		return &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to get motion clip", Cause: err}
	}

	setSecurityHeaders(w)
	setMediaHeaders(w, "video/mp4", "video/mp4")
	modTime := time.Unix(attachment.UpdatedTs, 0)
	http.ServeContent(w, r, attachment.UID+".mp4", modTime, bytes.NewReader(clipBlob))
	return nil
}

func (s *FileServerService) getOrExtractMotionClip(ctx context.Context, attachment *store.Attachment) ([]byte, error) {
	motionPath, err := s.getMotionPath(attachment)
	if err != nil {
		return nil, err
	}

	if blob, err := os.ReadFile(motionPath); err == nil {
		return blob, nil
	}

	blob, err := s.getAttachmentBlob(ctx, attachment)
	if err != nil {
		return nil, err
	}

	videoBlob, _ := motionphoto.ExtractVideo(blob)
	if len(videoBlob) == 0 {
		return nil, errors.New("motion video not found")
	}

	if err := writeCacheFile(motionPath, videoBlob); err != nil {
		return nil, errors.Wrap(err, "failed to cache motion clip")
	}

	return videoBlob, nil
}

func (s *FileServerService) getMotionPath(attachment *store.Attachment) (string, error) {
	cacheFolder := filepath.Join(s.Profile.Data, motionCacheFolder)
	if err := os.MkdirAll(cacheFolder, os.ModePerm); err != nil {
		return "", errors.Wrap(err, "failed to create motion cache folder")
	}

	return filepath.Join(cacheFolder, attachment.UID+".mp4"), nil
}

// =============================================================================
// Authentication & Authorization
// =============================================================================

// checkAttachmentPermission verifies the user has permission to access the attachment.
func (s *FileServerService) checkAttachmentPermission(ctx context.Context, r *http.Request, attachment *store.Attachment) (access.MemoReadClass, error) {
	// For unlinked attachments, only the creator or an admin can access, as in
	// the API's GetAttachment.
	if attachment.MemoID == nil {
		user, err := s.getCurrentUser(ctx, r)
		if err != nil {
			return access.MemoReadClassPrivate, &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to get current user", Cause: err}
		}
		if user == nil {
			return access.MemoReadClassPrivate, &httphandler.Error{Code: http.StatusUnauthorized, Message: "unauthorized access"}
		}
		if !access.CanManageAttachment(user, attachment) {
			return access.MemoReadClassPrivate, &httphandler.Error{Code: http.StatusForbidden, Message: "forbidden access"}
		}
		return access.MemoReadClassPrivate, nil
	}

	memo, err := s.Store.GetMemo(ctx, &store.FindMemo{ID: attachment.MemoID})
	if err != nil {
		return access.MemoReadClassPrivate, &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to find memo", Cause: err}
	}
	if memo == nil {
		return access.MemoReadClassPrivate, &httphandler.Error{Code: http.StatusNotFound, Message: "memo not found"}
	}

	allowAnonymous, err := s.Store.AllowsAnonymousAccess(ctx)
	if err != nil {
		return access.MemoReadClassPrivate, &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to get instance access policy", Cause: err}
	}
	var sharedMemoID *int32
	if shareToken := r.URL.Query().Get("share_token"); shareToken != "" {
		ms, err := s.Store.GetMemoShare(ctx, &store.FindMemoShare{UID: &shareToken})
		if err != nil {
			return access.MemoReadClassPrivate, &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to get memo share", Cause: err}
		}
		if ms != nil && !isMemoShareExpired(ms) {
			sharedMemoID = &ms.MemoID
		}
	}

	facts, err := access.ResolveMemoReadFacts(ctx, s.Store, memo)
	if err != nil {
		return access.MemoReadClassPrivate, &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to resolve memo access", Cause: err}
	}
	// Public and exact share-token reads do not depend on browser credentials.
	// Decide those first so an expired cookie cannot turn an otherwise valid
	// anonymous file request into a server error.
	anonymousContext, err := facts.WithViewer(ctx, s.Store, nil, allowAnonymous, sharedMemoID)
	if err != nil {
		return access.MemoReadClassPrivate, &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to resolve memo access", Cause: err}
	}
	if anonymousDecision := access.CheckMemoReadContext(anonymousContext); anonymousDecision.Allowed() {
		return anonymousDecision.Class, nil
	}

	user, err := s.getCurrentUser(ctx, r)
	if err != nil {
		return access.MemoReadClassPrivate, &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to get current user", Cause: err}
	}
	readContext, err := facts.WithViewer(ctx, s.Store, user, allowAnonymous, sharedMemoID)
	if err != nil {
		return access.MemoReadClassPrivate, &httphandler.Error{Code: http.StatusInternalServerError, Message: "failed to find space membership", Cause: err}
	}
	decision := access.CheckMemoReadContext(readContext)
	switch decision.Denial {
	case access.MemoReadDenialNone:
		return decision.Class, nil
	case access.MemoReadDenialNotFound:
		return access.MemoReadClassPrivate, &httphandler.Error{Code: http.StatusNotFound, Message: "memo not found"}
	case access.MemoReadDenialUnauthenticated:
		return access.MemoReadClassPrivate, &httphandler.Error{Code: http.StatusUnauthorized, Message: "unauthorized access"}
	default:
		return access.MemoReadClassPrivate, &httphandler.Error{Code: http.StatusForbidden, Message: "forbidden access"}
	}
}

// getCurrentUser retrieves the current authenticated user from the request.
// Authentication priority: Bearer token (Access Token V2 or PAT) > Refresh token cookie.
// A stale, revoked or malformed session cookie counts as anonymous, so the caller
// answers with its normal unauthenticated response instead of a server error.
func (s *FileServerService) getCurrentUser(ctx context.Context, r *http.Request) (*store.User, error) {
	authHeader := r.Header.Get("Authorization")
	// A proxy may forward several Cookie headers. Use the first one with a refresh token, as the API does.
	cookieHeader := ""
	for _, header := range r.Header.Values("Cookie") {
		if auth.ExtractRefreshTokenFromCookie(header) != "" {
			cookieHeader = header
			break
		}
	}
	user, err := s.authenticator.AuthenticateToUser(ctx, authHeader, cookieHeader)
	if errors.Is(err, auth.ErrInvalidRefreshToken) {
		return nil, nil
	}
	return user, err
}

// =============================================================================
// Helper Functions
// =============================================================================

// writeCacheFile stores a derived file in a temp file first. Its path is read
// without a lock and never checked again, so a partial file there, from a write
// still in progress or one that failed on a full disk, would be served as is.
func writeCacheFile(path string, content []byte) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".memos-cache-*")
	if err != nil {
		return errors.Wrap(err, "failed to create cache file")
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if _, err := file.Write(content); err != nil {
		return errors.Wrap(err, "failed to write cache file")
	}
	if err := file.Chmod(0644); err != nil {
		return errors.Wrap(err, "failed to set cache file permissions")
	}
	if err := file.Close(); err != nil {
		return errors.Wrap(err, "failed to close cache file")
	}
	return errors.Wrap(os.Rename(file.Name(), path), "failed to finalize cache file")
}

// identifierPathValue returns the decoded {identifier}. RoutingRequest leaves
// it escaped when it matched RawPath; a canonical path was already decoded by
// ServeMux, so decoding that again would corrupt a literal-percent username.
func identifierPathValue(r *http.Request) (string, error) {
	identifier := r.PathValue("identifier")
	if r.URL.RawPath == "" {
		return identifier, nil
	}
	identifier, err := url.PathUnescape(identifier)
	if err != nil {
		return "", &httphandler.Error{Code: http.StatusBadRequest, Message: "invalid identifier"}
	}
	return identifier, nil
}

// sanitizeContentType converts potentially dangerous MIME types to safe alternatives.
func sanitizeContentType(mimeType string) string {
	contentType := mimeType
	if strings.HasPrefix(contentType, "text/") {
		contentType += "; charset=utf-8"
	}
	// Normalize for case-insensitive lookup.
	if xssUnsafeTypes[strings.ToLower(mimeType)] {
		return "application/octet-stream"
	}
	return contentType
}

// parseDataURI extracts MIME type and decoded data from a data URI.
func parseDataURI(dataURI string) (string, []byte, error) {
	matches := dataURIRegex.FindStringSubmatch(dataURI)
	if len(matches) != 3 {
		return "", nil, errors.New("invalid data URI format")
	}

	imageType := matches[1]
	imageData, err := base64.StdEncoding.DecodeString(matches[2])
	if err != nil {
		return "", nil, errors.Wrap(err, "failed to decode base64 data")
	}

	return imageType, imageData, nil
}

// isMediaType checks if the MIME type is video or audio.
func isMediaType(mimeType string) bool {
	return strings.HasPrefix(mimeType, "video/") || strings.HasPrefix(mimeType, "audio/")
}

// setSecurityHeaders sets common security headers for all responses.
func setSecurityHeaders(w http.ResponseWriter) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline';")
}

// setMediaHeaders sets headers for media file responses.
func setMediaHeaders(w http.ResponseWriter, contentType, originalType string) {
	h := w.Header()
	h.Set("Content-Type", contentType)
	if h.Get("Cache-Control") == "" {
		h.Set("Cache-Control", cacheMaxAge)
	}

	// Support HDR/wide color gamut for images and videos.
	if strings.HasPrefix(originalType, "image/") || strings.HasPrefix(originalType, "video/") {
		h.Set("Color-Gamut", "srgb, p3, rec2020")
	}
}

// isMemoShareExpired returns true if the share has a defined expiry that has already passed.
func isMemoShareExpired(ms *store.MemoShare) bool {
	return ms.ExpiresTs != nil && time.Now().Unix() > *ms.ExpiresTs
}
