package testutil

import (
	"bytes"
	"encoding/binary"
)

// BuildTIFF returns a TIFF holding one uncompressed gray image per subfile
// type. 0 is a page; 1 marks a reduced-resolution copy, such as a thumbnail.
func BuildTIFF(subfileTypes ...uint32) []byte {
	order := binary.LittleEndian
	out := []byte("II*\x00\x00\x00\x00\x00")
	link := 4 // Where the offset of the next image goes.
	for i, subfileType := range subfileTypes {
		pixels := bytes.Repeat([]byte{uint8(40 * (i + 1))}, 8*8)
		strip := len(out)
		out = append(out, pixels...)
		order.PutUint32(out[link:], uint32(len(out)))
		entries := [][2]uint32{
			{254, subfileType},         // NewSubfileType
			{256, 8},                   // ImageWidth
			{257, 8},                   // ImageLength
			{258, 8},                   // BitsPerSample
			{259, 1},                   // Compression: none
			{262, 1},                   // PhotometricInterpretation: black is zero
			{273, uint32(strip)},       // StripOffsets
			{278, 8},                   // RowsPerStrip
			{279, uint32(len(pixels))}, // StripByteCounts
		}
		out = order.AppendUint16(out, uint16(len(entries)))
		for _, entry := range entries {
			out = order.AppendUint16(out, uint16(entry[0]))
			out = order.AppendUint16(out, 4) // LONG
			out = order.AppendUint32(out, 1)
			out = order.AppendUint32(out, entry[1])
		}
		link = len(out)
		out = order.AppendUint32(out, 0)
	}
	return out
}
