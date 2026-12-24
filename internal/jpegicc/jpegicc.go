// Package jpegicc carries the ICC color profile of a JPEG over to a re-encoded
// copy. The Go encoder writes no profile, and pixel values only mean the right
// colors together with theirs: without it, a Display P3 photo is shown as sRGB
// and looks dull.
package jpegicc

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"io"
	"slices"

	"github.com/pkg/errors"
)

const (
	markerSOS  = 0xda // Start of scan: no metadata segments follow.
	markerAPP2 = 0xe2

	// headerSize is the size of an ICC profile header.
	headerSize = 128
)

var segmentPrefix = []byte("ICC_PROFILE\x00")

// Extract returns the APP2 segments that hold the ICC profile of a JPEG, in
// chunk order, or nil when there is none to carry over. The decoder converts
// CMYK and gray images to RGB, so only an RGB profile still applies to its
// output. An incomplete profile, or one with bytes beyond its declared size, is
// not returned.
func Extract(source io.Reader) []byte {
	reader := bufio.NewReader(source)
	var soi [2]byte
	if _, err := io.ReadFull(reader, soi[:]); err != nil || soi != [2]byte{0xff, 0xd8} {
		return nil
	}
	var chunks [256][]byte // By chunk number, which starts at 1.
	var count byte
	for {
		marker, data, err := readSegment(reader)
		if err != nil {
			return nil
		}
		if marker == markerSOS {
			break
		}
		chunk, ok := bytes.CutPrefix(data, segmentPrefix)
		if marker != markerAPP2 || !ok {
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
		segments = append(segments, 0xff, markerAPP2)
		segments = binary.BigEndian.AppendUint16(segments, uint16(len(data)+2))
		segments = append(segments, data...)
		profile = append(profile, data[len(segmentPrefix)+2:]...)
	}
	// The header starts with the profile size and has the color space at offset 16.
	if len(profile) < headerSize || int64(binary.BigEndian.Uint32(profile)) != int64(len(profile)) || string(profile[16:20]) != "RGB " {
		return nil
	}
	return segments
}

// Insert returns an encoded JPEG with the segments from Extract added to it.
func Insert(encoded, segments []byte) []byte {
	return slices.Insert(encoded, 2, segments...) // Right after the SOI marker.
}

// readSegment reads the next marker and the data of its segment.
func readSegment(reader *bufio.Reader) (byte, []byte, error) {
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
