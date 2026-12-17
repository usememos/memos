package deepseek

import (
	"testing"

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
