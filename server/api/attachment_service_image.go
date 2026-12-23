package api

import (
	"bufio"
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
// to minimize visual degradation, and a JPEG keeps its color profile. The re-encoded output is returned in memory; its size
// is bounded by imagelimit.MaxPixels, which the decoder already has to hold.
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
	if _, err := source.Seek(0, io.SeekStart); err != nil {
		return nil, errors.Wrap(err, "failed to rewind image")
	}
	colorProfile := readJPEGColorProfile(source)
	var buf bytes.Buffer
	if mimeType == "image/png" {
		err = imaging.Encode(&buf, img, imaging.PNG)
	} else {
		err = imaging.Encode(&buf, img, imaging.JPEG, imaging.JPEGQuality(defaultJPEGQuality))
	}
	if err != nil {
		return nil, errors.Wrap(err, "failed to encode image")
	}
	if len(colorProfile) > 0 && mimeType != "image/png" {
		return slices.Insert(buf.Bytes(), 2, colorProfile...), nil // Right after the SOI marker.
	}
	return buf.Bytes(), nil
}

// readJPEGColorProfile returns the APP2 segments that hold a JPEG's ICC color
// profile, or nil when the re-encoded image does not need one. The pixel values
// only mean the right colors together with that profile: without it, a Display P3
// photo is shown as sRGB and looks dull. The decoder converts CMYK and gray
// images to RGB, so only an RGB profile still applies, and an sRGB profile adds
// nothing to an image that is read as sRGB anyway.
func readJPEGColorProfile(source io.Reader) []byte {
	reader := bufio.NewReader(source)
	var soi [2]byte
	if _, err := io.ReadFull(reader, soi[:]); err != nil || soi != [2]byte{0xff, 0xd8} {
		return nil
	}
	var segments, profile []byte
	for {
		var header [4]byte // Marker and length; the length counts its own two bytes.
		if _, err := io.ReadFull(reader, header[:]); err != nil || header[0] != 0xff {
			return nil
		}
		if header[1] == 0xda { // Start of scan: no more metadata segments.
			break
		}
		length := int(binary.BigEndian.Uint16(header[2:]))
		if length < 2 {
			return nil
		}
		data := make([]byte, length-2)
		if _, err := io.ReadFull(reader, data); err != nil {
			return nil
		}
		// The identifier is followed by the chunk number and the chunk count.
		if chunk, ok := bytes.CutPrefix(data, []byte("ICC_PROFILE\x00")); ok && header[1] == 0xe2 && len(chunk) > 2 {
			segments = append(append(segments, header[:]...), data...)
			profile = append(profile, chunk[2:]...)
		}
	}
	if len(profile) < 128 || string(profile[16:20]) != "RGB " {
		return nil
	}
	// Names are ASCII or UTF-16. "Display P3 Gamut with sRGB Transfer" is not sRGB.
	names := bytes.ReplaceAll(profile, []byte{0}, nil)
	if bytes.Contains(names, []byte("sRGB")) && !bytes.Contains(names, []byte("P3")) {
		return nil
	}
	return segments
}
