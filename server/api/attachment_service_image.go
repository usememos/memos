package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"math"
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

var iccSegmentPrefix = []byte("ICC_PROFILE\x00")

// readJPEGColorProfile returns the APP2 segments that hold a JPEG's ICC color
// profile, or nil when the re-encoded image does not need one. The pixel values
// only mean the right colors together with that profile: without it, a Display P3
// photo is shown as sRGB and looks dull. The decoder converts CMYK and gray
// images to RGB, so only an RGB profile still applies, and an sRGB profile adds
// nothing to an image that is read as sRGB anyway. An incomplete profile, or one
// with bytes beyond its declared size, is dropped.
func readJPEGColorProfile(source io.Reader) []byte {
	reader := bufio.NewReader(source)
	var soi [2]byte
	if _, err := io.ReadFull(reader, soi[:]); err != nil || soi != [2]byte{0xff, 0xd8} {
		return nil
	}
	var chunks [256][]byte // By chunk number, which starts at 1.
	var count byte
	for {
		marker, data, err := readJPEGSegment(reader)
		if err != nil {
			return nil
		}
		if marker == 0xda { // Start of scan: no more metadata segments.
			break
		}
		chunk, ok := bytes.CutPrefix(data, iccSegmentPrefix)
		if marker != 0xe2 || !ok {
			continue
		}
		// The identifier is followed by the chunk number and the chunk count.
		if len(chunk) < 2 || chunk[0] == 0 || chunk[0] > chunk[1] || chunks[chunk[0]] != nil || (count != 0 && chunk[1] != count) {
			return nil
		}
		count = chunk[1]
		chunks[chunk[0]] = data
	}
	var segments, profile []byte
	for _, data := range chunks[1 : int(count)+1] {
		if data == nil {
			return nil
		}
		length := len(data) + 2
		segments = append(segments, 0xff, 0xe2, byte(length>>8), byte(length))
		segments = append(segments, data...)
		profile = append(profile, data[len(iccSegmentPrefix)+2:]...)
	}
	if len(profile) < 132 || int64(binary.BigEndian.Uint32(profile)) != int64(len(profile)) || string(profile[16:20]) != "RGB " || isSRGBProfile(profile) {
		return nil
	}
	return segments
}

// readJPEGSegment reads the next marker and the data of its segment.
func readJPEGSegment(reader *bufio.Reader) (byte, []byte, error) {
	marker, err := reader.ReadByte()
	if err != nil || marker != 0xff {
		return 0, nil, errors.New("missing JPEG marker")
	}
	for marker == 0xff { // Fill bytes may precede the marker code.
		if marker, err = reader.ReadByte(); err != nil {
			return 0, nil, err
		}
	}
	var length [2]byte // Counts its own two bytes.
	if _, err := io.ReadFull(reader, length[:]); err != nil {
		return 0, nil, err
	}
	size := int(binary.BigEndian.Uint16(length[:])) - 2
	if size < 0 {
		return 0, nil, errors.New("invalid JPEG segment length")
	}
	data := make([]byte, size)
	_, err = io.ReadFull(reader, data)
	return marker, data, err
}

// srgbPrimaries are the XYZ values of red, green and blue in an sRGB profile.
var srgbPrimaries = map[string][3]float64{
	"rXYZ": {0.4361, 0.2225, 0.0139},
	"gXYZ": {0.3851, 0.7169, 0.0971},
	"bXYZ": {0.1431, 0.0606, 0.7141},
}

// isSRGBProfile reports whether an ICC profile of at least 132 bytes names sRGB
// and has its primaries and transfer curves. The name alone is not enough:
// "Display P3 Gamut with sRGB Transfer" and linear sRGB are different color spaces.
func isSRGBProfile(profile []byte) bool {
	// Names are ASCII or UTF-16.
	if !bytes.Contains(bytes.ReplaceAll(profile, []byte{0}, nil), []byte("sRGB")) {
		return false
	}
	primaries, curves := 0, 0
	// The tag table holds a signature, an offset and a size per tag.
	for tags := profile[132:]; len(tags) >= 12 && primaries+curves < 6; tags = tags[12:] {
		name := string(tags[:4])
		want, isPrimary := srgbPrimaries[name]
		if !isPrimary && name != "rTRC" && name != "gTRC" && name != "bTRC" {
			continue
		}
		start := int64(binary.BigEndian.Uint32(tags[4:]))
		end := start + int64(binary.BigEndian.Uint32(tags[8:]))
		if end > int64(len(profile)) {
			return false
		}
		if tag := profile[start:end]; isPrimary {
			if !hasFixedPoints(tag, 8, want[:]) {
				return false
			}
			primaries++
		} else {
			if !isSRGBCurve(tag) {
				return false
			}
			curves++
		}
	}
	return primaries == 3 && curves == 3
}

// isSRGBCurve reports whether a transfer curve tag holds the sRGB curve, either
// as its formula or as a table of values.
func isSRGBCurve(tag []byte) bool {
	formula := []float64{2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045}
	if bytes.HasPrefix(tag, []byte("para\x00\x00\x00\x00\x00\x03")) {
		return hasFixedPoints(tag, 12, formula)
	}
	if bytes.HasPrefix(tag, []byte("para\x00\x00\x00\x00\x00\x04")) { // The same with two offsets.
		return hasFixedPoints(tag, 12, append(formula, 0, 0))
	}
	if len(tag) < 12 || string(tag[:4]) != "curv" {
		return false
	}
	count, values := int(binary.BigEndian.Uint32(tag[8:])), tag[12:]
	if count < 2 || count > len(values)/2 { // A single value is a plain gamma.
		return false
	}
	value := func(i int) float64 {
		return float64(binary.BigEndian.Uint16(values[i*2:])) / 65535
	}
	// Values between two entries are interpolated, so a short table can match the
	// curve at its entries only. Compare the 256 levels a JPEG channel can have.
	for level := range 256 {
		x := float64(level) / 255
		position := x * float64(count-1)
		i := min(int(position), count-2)
		got := value(i) + (value(i+1)-value(i))*(position-float64(i))
		want := x / 12.92
		if x > 0.04045 {
			want = math.Pow((x+0.055)/1.055, 2.4)
		}
		if math.Abs(got-want) > 0.002 {
			return false
		}
	}
	return true
}

// hasFixedPoints reports whether a tag holds these fixed-point numbers at an offset.
func hasFixedPoints(tag []byte, offset int, want []float64) bool {
	if len(tag) < offset+4*len(want) {
		return false
	}
	for i, value := range want {
		got := float64(int32(binary.BigEndian.Uint32(tag[offset+4*i:]))) / 65536
		if math.Abs(got-value) > 0.002 {
			return false
		}
	}
	return true
}
