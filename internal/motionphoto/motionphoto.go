package motionphoto

import (
	"bytes"
	"encoding/binary"
	"encoding/xml"
	"io"
	"regexp"
	"strings"
)

type Detection struct {
	VideoStart              int
	PresentationTimestampUs int64
}

var (
	xmpStart                    = regexp.MustCompile(`<(?:[\w.-]+:)?(?:xmpmeta|RDF|Description)(?:\s|>)`)
	motionPhotoMarkerRegex      = regexp.MustCompile(`(?i)(?:Camera:MotionPhoto|GCamera:MotionPhoto|MicroVideo)["'=:\s>]+1`)
	motionPhotoRegex            = regexp.MustCompile(`(?i)(?:^|[<\s])G?Camera:MotionPhoto["'=:\s>]+1`)
	presentationRegex           = regexp.MustCompile(`(?i)(?:^|[<\s])G?Camera:MotionPhotoPresentationTimestampUs["'=:\s>]+(-?\d+)`)
	microVideoPresentationRegex = regexp.MustCompile(`(?i)(?:^|[<\s])G?Camera:MicroVideoPresentationTimestampUs["'=:\s>]+(-?\d+)`)
	microVideoOffsetRegex       = regexp.MustCompile(`(?i)(?:Camera:MicroVideoOffset|GCamera:MicroVideoOffset)["'=:\s>]+(\d+)`)
)

const maxMetadataScanBytes = 256 * 1024

// DetectJPEG detects embedded video in an in-memory JPEG.
func DetectJPEG(blob []byte) *Detection {
	// bytes.Reader never fails within bounds, so the error is unreachable.
	detection, _ := DetectJPEGReader(bytes.NewReader(blob), int64(len(blob)))
	return detection
}

func ExtractVideo(blob []byte) ([]byte, *Detection) {
	detection := DetectJPEG(blob)
	if detection == nil {
		return nil, nil
	}

	videoBlob := blob[detection.VideoStart:]
	if !looksLikeMP4(videoBlob) {
		return nil, nil
	}

	return videoBlob, detection
}

// XMP prefixes are local to an element. Let the XML decoder resolve them
// before choosing between Motion Photo and legacy MicroVideo properties.
func cameraProperties(header []byte) (map[string]string, bool) {
	if !bytes.Contains(header, []byte("xmlns")) {
		return nil, false
	}
	// APP1 packets can carry unrelated metadata. Never run the fragment
	// matcher over a successfully decoded packet from another namespace.
	// An invalid byte in an unrelated attribute must not hide later properties.
	header = bytes.ToValidUTF8(header, []byte("\uFFFD"))
	var legacy map[string]string
	decoded := false
	for {
		start := xmpStart.FindIndex(header)
		if start == nil {
			return legacy, decoded || legacy != nil
		}
		header = header[start[0]:]
		decoder := xml.NewDecoder(bytes.NewReader(header))
		values, ok := readCameraPacket(decoder)
		end := max(1, decoder.InputOffset())
		if !ok && end == int64(len(header)) && len(values) == 0 {
			values = recoverCameraPacket(header[:end])
		}
		decoded = decoded || ok
		if values["MotionPhoto"] == "1" {
			return values, true
		}
		// A later Motion Photo packet takes precedence over MicroVideo.
		if legacy == nil && values["MicroVideo"] == "1" {
			legacy = values
		}
		header = header[end:]
	}
}

// A scan can end partway through an opening tag. Recover the complete
// properties in that tag while still checking their XML namespace.
func recoverCameraPacket(packet []byte) map[string]string {
	if bytes.LastIndexByte(packet, '<') <= bytes.LastIndexByte(packet, '>') {
		return nil
	}
	// Stop at the last complete attribute rather than inventing the end of
	// a partially scanned timestamp or namespace declaration.
	var quote byte
	end := 0
	for i := bytes.LastIndexByte(packet, '<'); i < len(packet); i++ {
		switch {
		case quote != 0 && packet[i] == quote:
			quote = 0
			end = i + 1
		case quote == 0 && (packet[i] == '"' || packet[i] == '\''):
			quote = packet[i]
		}
	}
	if end == 0 {
		return nil
	}
	reader := io.MultiReader(bytes.NewReader(packet[:end]), strings.NewReader("/>"))
	values, _ := readCameraPacket(xml.NewDecoder(reader))
	return values
}

func readCameraPacket(decoder *xml.Decoder) (map[string]string, bool) {
	const cameraNS = "http://ns.google.com/photos/1.0/camera/"
	values := make(map[string]string)
	depth := 0
	for {
		token, err := decoder.Token()
		if err != nil {
			return values, false
		}
		switch t := token.(type) {
		case xml.StartElement:
			if t.Name.Space == cameraNS {
				var value string
				if err := decoder.DecodeElement(&value, &t); err != nil {
					return values, false
				}
				values[t.Name.Local] = strings.TrimSpace(value)
				continue
			}
			depth++
			for _, attr := range t.Attr {
				if attr.Name.Space == cameraNS {
					values[attr.Name.Local] = attr.Value
				}
			}
		case xml.EndElement:
			depth--
			if depth == 0 {
				return values, true
			}
		}
	}
}

func presentationTimestampText(text string) string {
	matches := presentationRegex.FindStringSubmatch(text)
	if len(matches) != 2 && !motionPhotoRegex.MatchString(text) {
		// MicroVideo, the format before Motion Photo, has its own property.
		matches = microVideoPresentationRegex.FindStringSubmatch(text)
	}
	if len(matches) != 2 {
		return ""
	}
	return matches[1]
}

func findEmbeddedMP4Start(blob []byte) int {
	searchFrom := len(blob)
	for searchFrom >= 8 {
		index := bytes.LastIndex(blob[:searchFrom], []byte("ftyp"))
		if index < 4 {
			return -1
		}

		start := index - 4
		if looksLikeMP4(blob[start:]) {
			return start
		}

		searchFrom = index
	}

	return -1
}

func looksLikeMP4(blob []byte) bool {
	if len(blob) < 12 || !bytes.Equal(blob[4:8], []byte("ftyp")) {
		return false
	}

	size := binary.BigEndian.Uint32(blob[:4])
	return size == 1 || size >= 8
}
