package motionphoto

import (
	"bytes"
	"io"
	"slices"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/internal/testutil"
)

func TestDetectJPEG(t *testing.T) {
	t.Parallel()

	blob := testutil.BuildMotionPhotoJPEG()
	detection := DetectJPEG(blob)
	require.NotNil(t, detection)
	require.Positive(t, detection.VideoStart)
	require.EqualValues(t, 123456, detection.PresentationTimestampUs)

	videoBlob, extracted := ExtractVideo(blob)
	require.NotNil(t, extracted)
	require.True(t, bytes.Equal(videoBlob[:4], []byte{0x00, 0x00, 0x00, 0x10}))
	require.Equal(t, []byte("ftyp"), videoBlob[4:8])
}

func TestFindEmbeddedMP4StartBacktrackBounds(t *testing.T) {
	t.Parallel()

	t.Run("back-to-back ftyp bytes do not get truncated", func(t *testing.T) {
		prefix := bytes.Repeat([]byte{0xff}, 16)
		// Valid 12-byte ftyp box whose major brand is also "ftyp".
		// The trailing "ftyp" at offset +8 fails looksLikeMP4 (< 12 remaining bytes),
		// so backtracking must keep offset +4..+8 intact.
		mp4 := []byte{0x00, 0x00, 0x00, 0x0c, 'f', 't', 'y', 'p', 'f', 't', 'y', 'p'}
		blob := slices.Concat(prefix, mp4)
		require.Equal(t, len(prefix), findEmbeddedMP4Start(blob))
	})

	t.Run("valid MP4 at offset 0 after rejected trailing ftyp", func(t *testing.T) {
		blob := []byte{0x00, 0x00, 0x00, 0x0c, 'f', 't', 'y', 'p', 'f', 't', 'y', 'p'}
		require.Equal(t, 0, findEmbeddedMP4Start(blob))
	})
}

// eofAtEndReaderAt implements the io.ReaderAt contract by returning
// (len(p), io.EOF) whenever a read reaches the exact end of the underlying data.
type eofAtEndReaderAt struct {
	data []byte
}

func (r eofAtEndReaderAt) ReadAt(p []byte, off int64) (int, error) {
	if off < 0 || off >= int64(len(r.data)) {
		return 0, io.EOF
	}
	n := copy(p, r.data[off:])
	if off+int64(n) == int64(len(r.data)) {
		return n, io.EOF
	}
	return n, nil
}

func TestDetectJPEGReaderHandlesEOFAtExactEnd(t *testing.T) {
	t.Parallel()

	t.Run("small motion photo header and microvideo probe reach EOF", func(t *testing.T) {
		mp4 := []byte{0x00, 0x00, 0x00, 0x0c, 'f', 't', 'y', 'p', 'm', 'p', '4', '2'}
		jpegHeader := []byte("\xFF\xD8\xFF\xE1GCamera:MotionPhoto=\"1\" GCamera:MicroVideoOffset=\"12\"\xFF\xD9")
		blob := slices.Concat(jpegHeader, mp4)

		detection, err := DetectJPEGReader(eofAtEndReaderAt{data: blob}, int64(len(blob)))
		require.NoError(t, err)
		require.NotNil(t, detection)
		require.Equal(t, len(jpegHeader), detection.VideoStart)
	})

	t.Run("large motion photo backward block scan reaches EOF", func(t *testing.T) {
		jpegHeader := []byte("\xFF\xD8\xFF\xE1Camera:MotionPhoto=\"1\" Camera:MotionPhotoPresentationTimestampUs=\"42000\"")
		padding := bytes.Repeat([]byte{0x00}, maxMetadataScanBytes+1024)
		mp4 := []byte{0x00, 0x00, 0x00, 0x10, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm', 0x00, 0x00, 0x00, 0x00}
		blob := slices.Concat(jpegHeader, padding, mp4)

		detection, err := DetectJPEGReader(eofAtEndReaderAt{data: blob}, int64(len(blob)))
		require.NoError(t, err)
		require.NotNil(t, detection)
		require.Equal(t, len(jpegHeader)+len(padding), detection.VideoStart)
		require.EqualValues(t, 42000, detection.PresentationTimestampUs)
	})

	t.Run("truncated reader still returns EOF error", func(t *testing.T) {
		blob := testutil.BuildMotionPhotoJPEG()
		_, err := DetectJPEGReader(eofAtEndReaderAt{data: blob[:len(blob)-1]}, int64(len(blob)))
		require.ErrorIs(t, err, io.EOF)
	})
}
