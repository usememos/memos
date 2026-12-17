package deepseek

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/at-wat/ebml-go"
	"github.com/at-wat/ebml-go/webm"
	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/provider/ai"
	"github.com/usememos/memos/provider/ai/audiollm"
)

func TestRejectUnsupportedAudioBeforeUpload(t *testing.T) {
	for _, tc := range []struct {
		contentType string
		data        []byte
	}{
		{"audio/mp4", []byte("unsupported")},
		{"audio/webm;codecs=opus", []byte("invalid")},
		{"audio/wav", make([]byte, (8<<20)+1)},
	} {
		t.Run(tc.contentType, func(t *testing.T) {
			_, err := Transcribe(t.Context(), ai.ProviderConfig{}, tc.data, tc.contentType)
			require.ErrorIs(t, err, audiollm.ErrUnsupportedAudio)
		})
	}
}

func TestOversizedWebMRejectedBeforeUpload(t *testing.T) {
	// A small compressed recording expands to over 8 MiB of stereo PCM.
	doc := struct{ Segment webm.Segment }{}
	doc.Segment.Tracks.TrackEntry = []webm.TrackEntry{{
		TrackNumber: 1, TrackType: 2, CodecID: "A_OPUS",
		CodecPrivate: []byte("OpusHead\x01\x02\x00\x00\x80\xbb\x00\x00\x00\x00\x00"),
		Audio:        &webm.Audio{Channels: 2, SamplingFrequency: 48000},
	}}
	blocks := make([]ebml.Block, 2200)
	for i := range blocks {
		blocks[i] = ebml.Block{TrackNumber: 1, Data: [][]byte{{0xf8, 0xff, 0xfe}}}
	}
	doc.Segment.Cluster = []webm.Cluster{{SimpleBlock: blocks}}
	var input bytes.Buffer
	require.NoError(t, ebml.Marshal(&doc, &input))
	require.Less(t, input.Len(), 8<<20)
	_, err := Transcribe(t.Context(), ai.ProviderConfig{}, input.Bytes(), "audio/webm;codecs=opus")
	require.ErrorIs(t, err, audiollm.ErrUnsupportedAudio)
	require.ErrorContains(t, err, "8 MiB")
}

func TestMissingTranscript(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte("{}"))
	}))
	defer server.Close()
	_, err := Transcribe(t.Context(), ai.ProviderConfig{Endpoint: server.URL, APIKey: "test"}, []byte("RIFF"), "audio/wav")
	require.EqualError(t, err, "DeepSeek ASR response missing text")
}
