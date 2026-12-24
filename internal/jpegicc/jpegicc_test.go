package jpegicc

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/jpeg"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func segment(marker byte, data string) string {
	return string(binary.BigEndian.AppendUint16([]byte{0xff, marker}, uint16(len(data)+2))) + data
}

func icc(number, count byte, data string) string {
	return segment(markerAPP2, "ICC_PROFILE\x00"+string([]byte{number, count})+data)
}

// profile returns an ICC profile: its size, the color space at offset 16 and data after the header.
func profile(colorSpace string) string {
	body := strings.Repeat("\x00", 12) + colorSpace + strings.Repeat("\x00", 108) + "profile data"
	return string(binary.BigEndian.AppendUint32(nil, uint32(4+len(body)))) + body
}

func TestExtractAndInsert(t *testing.T) {
	t.Parallel()

	var encoded bytes.Buffer
	require.NoError(t, jpeg.Encode(&encoded, image.NewRGBA(image.Rect(0, 0, 8, 8)), nil))
	plain := encoded.String()

	rgb := profile("RGB ")
	whole, first, second := icc(1, 1, rgb), icc(1, 2, rgb[:100]), icc(2, 2, rgb[100:])
	for _, tt := range []struct {
		name     string
		segments string
		want     string
	}{
		{name: "one chunk", segments: whole, want: whole},
		{name: "two chunks", segments: first + second, want: first + second},
		{name: "chunks out of order", segments: second + first, want: first + second},
		{name: "after other metadata", segments: segment(0xe1, "Exif\x00\x00") + whole, want: whole},
		{name: "fill byte before the marker", segments: "\xff" + whole, want: whole},
		{name: "no profile"},
		{name: "CMYK", segments: icc(1, 1, profile("CMYK"))},
		{name: "gray", segments: icc(1, 1, profile("GRAY"))},
		{name: "missing chunk", segments: first},
		{name: "repeated chunk", segments: first + first + second},
		{name: "chunk without a number", segments: segment(markerAPP2, "ICC_PROFILE\x00")},
		{name: "chunk number zero", segments: icc(0, 1, rgb)},
		{name: "data after the profile", segments: icc(1, 1, rgb+"secret location")},
		{name: "shorter than a header", segments: icc(1, 1, "\x00\x00\x00\x04")},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			got := Extract(strings.NewReader(plain[:2] + tt.segments + plain[2:]))
			require.Equal(t, tt.want, string(got))

			copied := Insert([]byte(plain), got)
			require.Equal(t, plain[:2]+tt.want+plain[2:], string(copied))
			_, err := jpeg.Decode(bytes.NewReader(copied))
			require.NoError(t, err)
		})
	}

	require.Nil(t, Extract(strings.NewReader("not a JPEG")))
	require.Nil(t, Extract(strings.NewReader(plain[:2]+whole)), "ends before the image data")
}
