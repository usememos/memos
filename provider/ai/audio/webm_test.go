package audio

import (
	"bytes"
	"encoding/binary"
	"testing"

	"github.com/at-wat/ebml-go"
	"github.com/at-wat/ebml-go/webm"
	"github.com/stretchr/testify/require"
)

func TestIsWebMContentType(t *testing.T) {
	cases := []struct {
		in   string
		want bool
	}{
		{"audio/webm", true},
		{"audio/webm;codecs=opus", true},
		{"audio/webm; codecs=opus", true},
		{"AUDIO/WEBM", true},
		{"  audio/webm  ", true},
		{"audio/wav", false},
		{"audio/mp4", false},
		{"video/webm", false},
		{"", false},
		{"webm", false},
	}
	for _, tc := range cases {
		t.Run(tc.in, func(t *testing.T) {
			require.Equal(t, tc.want, IsWebMContentType(tc.in))
		})
	}
}

func TestWebMOpusToWAV_RejectsInvalidInput(t *testing.T) {
	t.Run("empty", func(t *testing.T) {
		_, err := WebMOpusToWAV(nil)
		require.Error(t, err)
	})

	t.Run("not webm", func(t *testing.T) {
		_, err := WebMOpusToWAV([]byte("hello world this is not webm"))
		require.Error(t, err)
	})

	t.Run("truncated webm header bytes", func(t *testing.T) {
		// Valid EBML magic but no Segment.
		_, err := WebMOpusToWAV([]byte{0x1A, 0x45, 0xDF, 0xA3})
		require.Error(t, err)
	})
}

func TestWebMOpusToWAVWithLimit(t *testing.T) {
	// Each Opus silence packet produces 960 samples per channel at 48 kHz.
	head := make([]byte, 19)
	copy(head, "OpusHead")
	head[8], head[9] = 1, 2
	binary.LittleEndian.PutUint16(head[10:], 1000) // pre-skip spans two packets
	doc := struct{ Segment webm.Segment }{}
	doc.Segment.Tracks.TrackEntry = []webm.TrackEntry{{
		TrackNumber: 1, TrackType: 2, CodecID: "A_OPUS", CodecPrivate: head, Audio: &webm.Audio{Channels: 2, SamplingFrequency: 48000},
	}}
	silence := ebml.Block{TrackNumber: 1, Data: [][]byte{{0xf8, 0xff, 0xfe}}}
	doc.Segment.Cluster = []webm.Cluster{{SimpleBlock: []ebml.Block{silence, silence}}}
	var input bytes.Buffer
	require.NoError(t, ebml.Marshal(&doc, &input))
	const size = 44 + (2*960-1000)*2*2
	wav, err := WebMOpusToWAVWithLimit(input.Bytes(), size)
	require.NoError(t, err)
	require.Len(t, wav, size)
	original, err := WebMOpusToWAV(input.Bytes())
	require.NoError(t, err)
	require.Equal(t, original, wav)

	// An invalid trailing packet must never be decoded after the limit trips.
	doc.Segment.Cluster[0].SimpleBlock = append(doc.Segment.Cluster[0].SimpleBlock, ebml.Block{TrackNumber: 1, Data: [][]byte{{0xff}}})
	input.Reset()
	require.NoError(t, ebml.Marshal(&doc, &input))
	_, err = WebMOpusToWAV(input.Bytes())
	require.ErrorContains(t, err, "decode opus packet")
	wav, err = WebMOpusToWAVWithLimit(input.Bytes(), size-1)
	require.ErrorIs(t, err, ErrWAVTooLarge)
	require.Nil(t, wav)
}
