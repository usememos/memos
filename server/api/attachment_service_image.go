package api

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"net/http"
	"slices"

	"github.com/disintegration/imaging"
	"github.com/pkg/errors"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/usememos/memos/internal/imagelimit"
	"github.com/usememos/memos/internal/jpegicc"
	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
)

func validateClientMotionMedia(motion *apipb.MotionMedia, attachmentUID string) (*storepb.MotionMedia, error) {
	if motion == nil {
		return nil, nil
	}

	if motion.Family != apipb.MotionMediaFamily_APPLE_LIVE_PHOTO {
		return nil, status.Errorf(codes.InvalidArgument, "only Apple Live Photo motion metadata can be provided by clients")
	}
	if motion.Role != apipb.MotionMediaRole_STILL && motion.Role != apipb.MotionMediaRole_VIDEO {
		return nil, status.Errorf(codes.InvalidArgument, "invalid Apple Live Photo motion role")
	}

	storeMotion := convertMotionMediaToStore(motion)
	if storeMotion.GroupId == "" {
		return nil, status.Errorf(codes.InvalidArgument, "motion media group_id is required")
	}
	if storeMotion.Family == storepb.MotionMediaFamily_ANDROID_MOTION_PHOTO && storeMotion.GroupId == "" {
		storeMotion.GroupId = attachmentUID
	}

	return storeMotion, nil
}

// shouldStripExif checks if the MIME type is an image format that may contain EXIF metadata.
// Returns true for formats like JPEG, TIFF, WebP, HEIC, and HEIF which commonly contain
// privacy-sensitive metadata such as GPS coordinates, camera settings, and device information.
func shouldStripExif(mimeType string) bool {
	return exifCapableImageTypes[mimeType]
}

// shouldStripExifContent reports whether the content must be stripped of
// EXIF metadata, judging by the declared type and by sniffing the leading
// bytes. The source is rewound afterwards.
func shouldStripExifContent(source io.ReadSeeker, declaredType string) (bool, error) {
	if shouldStripExif(declaredType) {
		return true, nil
	}
	if _, err := source.Seek(0, io.SeekStart); err != nil {
		return false, errors.Wrap(err, "failed to rewind attachment content")
	}
	header := make([]byte, 512)
	n, err := io.ReadFull(source, header)
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return false, errors.Wrap(err, "failed to read attachment header")
	}
	if _, err := source.Seek(0, io.SeekStart); err != nil {
		return false, errors.Wrap(err, "failed to rewind attachment content")
	}
	sniffed, ok := normalizeMimeType(http.DetectContentType(header[:n]))
	return ok && shouldStripExif(sniffed), nil
}

// hasMoreTIFFPages reports whether source is a TIFF with a page that
// stripImageExif would drop: the decoder reads only the first image. Thumbnails
// and transparency masks are images of their own too, but not pages.
func hasMoreTIFFPages(source io.ReaderAt) bool {
	// maxImages bounds the walk, since the links between images can form a loop.
	// A longer list may still have a page, so it counts as having one.
	const maxImages = 64

	header := make([]byte, 8)
	if _, err := source.ReadAt(header, 0); err != nil {
		return false
	}
	var order binary.ByteOrder
	switch string(header[:4]) {
	case "II*\x00":
		order = binary.LittleEndian
	case "MM\x00*":
		order = binary.BigEndian
	default:
		return false
	}

	first := int64(order.Uint32(header[4:]))
	offset := first
	for i := range maxImages {
		// An image is its tag count, the tags and the offset of the next image.
		count := make([]byte, 2)
		if _, err := source.ReadAt(count, offset); err != nil {
			return false
		}
		tags := make([]byte, 12*int(order.Uint16(count)))
		if _, err := source.ReadAt(tags, offset+2); err != nil {
			return false
		}
		if i > 0 && isTIFFPage(order, tags) {
			return true
		}
		next := make([]byte, 4)
		if _, err := source.ReadAt(next, offset+2+int64(len(tags))); err != nil {
			return false
		}
		if offset = int64(order.Uint32(next)); offset == 0 || offset == first {
			return false
		}
	}
	return true
}

// isTIFFPage reports whether the image with the given tags is a page rather
// than a thumbnail or a transparency mask.
func isTIFFPage(order binary.ByteOrder, tags []byte) bool {
	const (
		newSubfileType = 254 // Bit 0 is a reduced-resolution copy, bit 2 a mask.
		subfileType    = 255 // The older form: 2 is a reduced-resolution copy.
		typeShort      = 3
	)
	for tag := range slices.Chunk(tags, 12) {
		value := order.Uint32(tag[8:])
		if order.Uint16(tag[2:]) == typeShort {
			value = uint32(order.Uint16(tag[8:]))
		}
		switch order.Uint16(tag) {
		case newSubfileType:
			if value&(1<<0|1<<2) != 0 {
				return false
			}
		case subfileType:
			if value == 2 {
				return false
			}
		default:
		}
	}
	return true
}

func (s *APIService) acquireImageProcessingSlot(ctx context.Context) (func(), error) {
	if s.imageProcessingSemaphore == nil {
		return func() {}, nil
	}
	if err := s.imageProcessingSemaphore.Acquire(ctx, 1); err != nil {
		return nil, err
	}
	return func() {
		s.imageProcessingSemaphore.Release(1)
	}, nil
}

func validateImageReaderPixelCount(reader io.Reader) error {
	return imagelimit.CheckReader(reader)
}

// stripImageExif removes EXIF metadata from image files by decoding and re-encoding them.
// This prevents exposure of sensitive metadata such as GPS location, camera details, and timestamps.
//
// The function preserves the correct image orientation by applying EXIF orientation tags
// during decoding before stripping all metadata. Images are re-encoded with high quality
// to minimize visual degradation, and a JPEG keeps its RGB color profile. The re-encoded
// output is returned in memory; its size is bounded by imagelimit.MaxPixels, which the
// decoder already has to hold.
//
// Supported formats:
//   - JPEG/JPG: Re-encoded as JPEG with quality 95
//   - PNG: Re-encoded as PNG (lossless)
//   - TIFF/WebP/HEIC/HEIF: Re-encoded as JPEG with quality 95
//
// Returns the cleaned image data without any EXIF metadata, or an error if processing fails.
func stripImageExif(source io.ReadSeeker, mimeType string) ([]byte, error) {
	if _, err := source.Seek(0, io.SeekStart); err != nil {
		return nil, errors.Wrap(err, "failed to rewind image")
	}
	if err := validateImageReaderPixelCount(source); err != nil {
		return nil, err
	}
	if _, err := source.Seek(0, io.SeekStart); err != nil {
		return nil, errors.Wrap(err, "failed to rewind image")
	}
	img, err := imaging.Decode(source, imaging.AutoOrientation(true))
	if err != nil {
		return nil, errors.Wrap(err, "failed to decode image")
	}
	var buf bytes.Buffer
	if mimeType == "image/png" {
		if err := imaging.Encode(&buf, img, imaging.PNG); err != nil {
			return nil, errors.Wrap(err, "failed to encode image")
		}
		return buf.Bytes(), nil
	}
	if err := imaging.Encode(&buf, img, imaging.JPEG, imaging.JPEGQuality(defaultJPEGQuality)); err != nil {
		return nil, errors.Wrap(err, "failed to encode image")
	}
	if _, err := source.Seek(0, io.SeekStart); err != nil {
		return nil, errors.Wrap(err, "failed to rewind image")
	}
	return jpegicc.Insert(buf.Bytes(), jpegicc.Extract(source)), nil
}
