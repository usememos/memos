package api

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"math"
	"strings"
	"testing"

	"github.com/disintegration/imaging"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestShouldStripExif(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name     string
		mimeType string
		expected bool
	}{
		{
			name:     "JPEG should strip EXIF",
			mimeType: "image/jpeg",
			expected: true,
		},
		{
			name:     "JPG should strip EXIF",
			mimeType: "image/jpg",
			expected: true,
		},
		{
			name:     "TIFF should strip EXIF",
			mimeType: "image/tiff",
			expected: true,
		},
		{
			name:     "WebP should strip EXIF",
			mimeType: "image/webp",
			expected: true,
		},
		{
			name:     "HEIC should strip EXIF",
			mimeType: "image/heic",
			expected: true,
		},
		{
			name:     "HEIF should strip EXIF",
			mimeType: "image/heif",
			expected: true,
		},
		{
			name:     "PNG should not strip EXIF",
			mimeType: "image/png",
			expected: false,
		},
		{
			name:     "GIF should not strip EXIF",
			mimeType: "image/gif",
			expected: false,
		},
		{
			name:     "text file should not strip EXIF",
			mimeType: "text/plain",
			expected: false,
		},
		{
			name:     "PDF should not strip EXIF",
			mimeType: "application/pdf",
			expected: false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			result := shouldStripExif(tt.mimeType)
			assert.Equal(t, tt.expected, result)
		})
	}
}

func TestStripImageExif(t *testing.T) {
	t.Parallel()

	// Create a simple test image
	img := image.NewRGBA(image.Rect(0, 0, 100, 100))
	// Fill with red color
	for y := range 100 {
		for x := range 100 {
			img.Set(x, y, color.RGBA{R: 255, G: 0, B: 0, A: 255})
		}
	}

	// Encode as JPEG
	var buf bytes.Buffer
	err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90})
	require.NoError(t, err)
	originalData := buf.Bytes()

	t.Run("strip JPEG metadata", func(t *testing.T) {
		t.Parallel()

		strippedData, err := stripImageExif(bytes.NewReader(originalData), "image/jpeg")
		require.NoError(t, err)
		assert.NotEmpty(t, strippedData)

		// Verify it's still a valid image
		decodedImg, err := imaging.Decode(bytes.NewReader(strippedData))
		require.NoError(t, err)
		assert.Equal(t, 100, decodedImg.Bounds().Dx())
		assert.Equal(t, 100, decodedImg.Bounds().Dy())
	})

	t.Run("strip JPG metadata (alternate extension)", func(t *testing.T) {
		t.Parallel()

		strippedData, err := stripImageExif(bytes.NewReader(originalData), "image/jpg")
		require.NoError(t, err)
		assert.NotEmpty(t, strippedData)

		// Verify it's still a valid image
		decodedImg, err := imaging.Decode(bytes.NewReader(strippedData))
		require.NoError(t, err)
		assert.NotNil(t, decodedImg)
	})

	t.Run("strip PNG metadata", func(t *testing.T) {
		t.Parallel()

		// Encode as PNG first
		var pngBuf bytes.Buffer
		err := imaging.Encode(&pngBuf, img, imaging.PNG)
		require.NoError(t, err)

		strippedData, err := stripImageExif(bytes.NewReader(pngBuf.Bytes()), "image/png")
		require.NoError(t, err)
		assert.NotEmpty(t, strippedData)

		// Verify it's still a valid image
		decodedImg, err := imaging.Decode(bytes.NewReader(strippedData))
		require.NoError(t, err)
		assert.Equal(t, 100, decodedImg.Bounds().Dx())
		assert.Equal(t, 100, decodedImg.Bounds().Dy())
	})

	t.Run("handle WebP format by converting to JPEG", func(t *testing.T) {
		t.Parallel()

		// WebP format will be converted to JPEG
		strippedData, err := stripImageExif(bytes.NewReader(originalData), "image/webp")
		require.NoError(t, err)
		assert.NotEmpty(t, strippedData)

		// Verify it's a valid image
		decodedImg, err := imaging.Decode(bytes.NewReader(strippedData))
		require.NoError(t, err)
		assert.NotNil(t, decodedImg)
	})

	t.Run("handle HEIC format by converting to JPEG", func(t *testing.T) {
		t.Parallel()

		strippedData, err := stripImageExif(bytes.NewReader(originalData), "image/heic")
		require.NoError(t, err)
		assert.NotEmpty(t, strippedData)

		// Verify it's a valid image
		decodedImg, err := imaging.Decode(bytes.NewReader(strippedData))
		require.NoError(t, err)
		assert.NotNil(t, decodedImg)
	})

	t.Run("return error for invalid image data", func(t *testing.T) {
		t.Parallel()

		invalidData := []byte("not an image")
		_, err := stripImageExif(bytes.NewReader(invalidData), "image/jpeg")
		assert.Error(t, err)
		assert.Contains(t, err.Error(), "failed to decode image")
	})

	t.Run("return error for empty image data", func(t *testing.T) {
		t.Parallel()

		emptyData := []byte{}
		_, err := stripImageExif(bytes.NewReader(emptyData), "image/jpeg")
		assert.Error(t, err)
	})
}

func TestValidateImagePixelCountRejectsOversizedDimensions(t *testing.T) {
	t.Parallel()

	err := validateImageReaderPixelCount(bytes.NewReader(testPNGHeaderWithDimensions(100_000, 100_000)))
	require.Error(t, err)
	require.Contains(t, err.Error(), "image dimensions exceed maximum")
}

func TestStripImageExifRejectsOversizedDimensionsBeforeDecode(t *testing.T) {
	t.Parallel()

	_, err := stripImageExif(bytes.NewReader(testPNGHeaderWithDimensions(100_000, 100_000)), "image/png")
	require.Error(t, err)
	require.Contains(t, err.Error(), "image dimensions exceed maximum")
}

func testPNGHeaderWithDimensions(width, height uint32) []byte {
	var buf bytes.Buffer
	buf.Write([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'})

	ihdr := make([]byte, 13)
	binary.BigEndian.PutUint32(ihdr[0:4], width)
	binary.BigEndian.PutUint32(ihdr[4:8], height)
	ihdr[8] = 8
	ihdr[9] = 2

	writePNGChunk(&buf, "IHDR", ihdr)
	writePNGChunk(&buf, "IEND", nil)
	return buf.Bytes()
}

func writePNGChunk(buf *bytes.Buffer, chunkType string, data []byte) {
	_ = binary.Write(buf, binary.BigEndian, uint32(len(data)))
	buf.WriteString(chunkType)
	buf.Write(data)
	crc := crc32.ChecksumIEEE(append([]byte(chunkType), data...))
	_ = binary.Write(buf, binary.BigEndian, crc)
}

func TestStripImageExifKeepsColorProfile(t *testing.T) {
	t.Parallel()

	var plain bytes.Buffer
	require.NoError(t, jpeg.Encode(&plain, image.NewRGBA(image.Rect(0, 0, 8, 8)), nil))
	segment := func(marker byte, data string) string {
		size := len(data) + 2
		return string([]byte{0xff, marker, byte(size >> 8), byte(size)}) + data
	}
	number := func(value int) string {
		return string(binary.BigEndian.AppendUint32(nil, uint32(int32(value))))
	}
	fixed := func(value float64) string {
		return number(int(value * 65536))
	}
	// An ICC profile is its size, the color space at offset 16, a tag table at 128 and the tags' data.
	profile := func(colorSpace, name, curve string, red, green, blue [3]float64) string {
		table, data := string([]byte{0, 0, 0, 6}), name+strings.Repeat("\x00", 40-len(name))
		for i, primary := range [][3]float64{red, green, blue} {
			table += "rgb"[i:i+1] + "XYZ" + number(204+40+20*i) + number(20)
			data += "XYZ \x00\x00\x00\x00" + fixed(primary[0]) + fixed(primary[1]) + fixed(primary[2])
		}
		for _, channel := range "rgb" { // One curve for all channels, after the primaries.
			table += string(channel) + "TRC" + number(204+40+20*3) + number(len(curve))
		}
		data += curve
		body := strings.Repeat("\x00", 12) + colorSpace + strings.Repeat("\x00", 108) + table + data
		return number(4+len(body)) + body
	}
	icc := func(number, count byte, data string) string {
		return segment(0xe2, "ICC_PROFILE\x00"+string([]byte{number, count})+data)
	}
	p3Red, p3Green, p3Blue := [3]float64{0.5151, 0.2412, -0.0011}, [3]float64{0.2920, 0.6922, 0.0419}, [3]float64{0.1571, 0.0666, 0.7841}
	red, green, blue := [3]float64{0.4361, 0.2225, 0.0139}, [3]float64{0.3851, 0.7169, 0.0971}, [3]float64{0.1431, 0.0606, 0.7141}
	formula := "para\x00\x00\x00\x00\x00\x03\x00\x00" + fixed(2.4) + fixed(1/1.055) + fixed(0.055/1.055) + fixed(1/12.92) + fixed(0.04045)
	formulaWithOffsets := func(offset float64) string {
		return strings.Replace(formula, "\x03\x00\x00", "\x04\x00\x00", 1) + fixed(offset) + fixed(0)
	}
	table := func(count int) string { // The sRGB curve at evenly spaced inputs.
		data := "curv\x00\x00\x00\x00" + number(count)
		for i := range count {
			x := float64(i) / float64(count-1)
			y := x / 12.92
			if x > 0.04045 {
				y = math.Pow((x+0.055)/1.055, 2.4)
			}
			data += string(binary.BigEndian.AppendUint16(nil, uint16(math.Round(y*65535))))
		}
		return data
	}
	linear := "curv\x00\x00\x00\x00\x00\x00\x00\x00"
	gamma := "curv\x00\x00\x00\x00\x00\x00\x00\x01\x01\x00"
	displayP3 := profile("RGB ", "Display P3", formula, p3Red, p3Green, p3Blue)
	first, second := icc(1, 2, displayP3[:100]), icc(2, 2, displayP3[100:])

	for _, tt := range []struct {
		name string
		icc  string
		want string
	}{
		{name: "Display P3", icc: icc(1, 1, displayP3), want: icc(1, 1, displayP3)},
		{name: "two chunks", icc: first + second, want: first + second},
		{name: "chunks out of order", icc: second + first, want: first + second},
		{name: "fill byte before the marker", icc: "\xff" + icc(1, 1, displayP3), want: icc(1, 1, displayP3)},
		{name: "sRGB transfer only", icc: icc(1, 1, profile("RGB ", "Gamut with sRGB Transfer", formula, p3Red, p3Green, p3Blue)), want: icc(1, 1, profile("RGB ", "Gamut with sRGB Transfer", formula, p3Red, p3Green, p3Blue))},
		{name: "linear sRGB", icc: icc(1, 1, profile("RGB ", "sRGB", linear, red, green, blue)), want: icc(1, 1, profile("RGB ", "sRGB", linear, red, green, blue))},
		{name: "linear sRGB as a gamma value", icc: icc(1, 1, profile("RGB ", "sRGB", gamma, red, green, blue)), want: icc(1, 1, profile("RGB ", "sRGB", gamma, red, green, blue))},
		{name: "sRGB", icc: icc(1, 1, profile("RGB ", "s\x00R\x00G\x00B\x00", formula, red, green, blue))},
		{name: "linear sRGB as a table", icc: icc(1, 1, profile("RGB ", "sRGB", table(2), red, green, blue)), want: icc(1, 1, profile("RGB ", "sRGB", table(2), red, green, blue))},
		{name: "sRGB values at three inputs only", icc: icc(1, 1, profile("RGB ", "sRGB", table(3), red, green, blue)), want: icc(1, 1, profile("RGB ", "sRGB", table(3), red, green, blue))},
		{name: "sRGB formula with an offset", icc: icc(1, 1, profile("RGB ", "sRGB", formulaWithOffsets(0.1), red, green, blue)), want: icc(1, 1, profile("RGB ", "sRGB", formulaWithOffsets(0.1), red, green, blue))},
		{name: "sRGB with a curve table", icc: icc(1, 1, profile("RGB ", "sRGB", table(1024), red, green, blue))},
		{name: "sRGB formula with zero offsets", icc: icc(1, 1, profile("RGB ", "sRGB", formulaWithOffsets(0), red, green, blue))},
		{name: "CMYK", icc: icc(1, 1, profile("CMYK", "Coated FOGRA39", formula, red, green, blue))},
		{name: "missing chunk", icc: first},
		{name: "repeated chunk", icc: first + first + second},
		{name: "text after the profile", icc: icc(1, 1, displayP3+"secret location")},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			exif := segment(0xe1, "Exif\x00\x00secret location")
			source := string(plain.Bytes()[:2]) + exif + tt.icc + string(plain.Bytes()[2:])
			stripped, err := stripImageExif(strings.NewReader(source), "image/jpeg")
			require.NoError(t, err)
			assert.False(t, bytes.Contains(stripped, []byte("secret location")), "EXIF is removed")
			assert.True(t, bytes.HasPrefix(stripped[2:], []byte(tt.want)), "whole profile is kept")
			assert.Equal(t, strings.Count(tt.want, "ICC_PROFILE"), bytes.Count(stripped, []byte("ICC_PROFILE")), "nothing else is kept")
			_, err = jpeg.Decode(bytes.NewReader(stripped))
			require.NoError(t, err)
		})
	}
}
