package motionphoto

import (
	"bytes"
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
