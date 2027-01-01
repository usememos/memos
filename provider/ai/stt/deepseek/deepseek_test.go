package deepseek

import (
	"bytes"
	"encoding/binary"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/at-wat/ebml-go"
	"github.com/at-wat/ebml-go/webm"
	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/provider/ai"
	"github.com/usememos/memos/provider/ai/audiollm"
)

func TestASRPath(t *testing.T) {
	require.Equal(t, "v1/tools/asr", asrPath("https://api.deepseek.com"))
	require.Equal(t, "v1/tools/asr", asrPath("https://v1/"))
	require.Equal(t, "tools/asr", asrPath("https://proxy.example.com/deepseek/v1/"))
}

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

func TestWebMDurationLimit(t *testing.T) {
	// 6000 stereo silence packets of 20 ms reach the exact ASR limit.
	doc := struct{ Segment webm.Segment }{}
	doc.Segment.Tracks.TrackEntry = []webm.TrackEntry{{
		TrackNumber: 1, TrackType: 2, CodecID: "A_OPUS",
		CodecPrivate: []byte("OpusHead\x01\x02\x00\x00\x80\xbb\x00\x00\x00\x00\x00"),
		Audio:        &webm.Audio{Channels: 2, SamplingFrequency: 48000},
	}}
	blocks := make([]ebml.Block, 6000)
	for i := range blocks {
		blocks[i] = ebml.Block{TrackNumber: 1, Data: [][]byte{{0xf8, 0xff, 0xfe}}}
	}
	doc.Segment.Cluster = []webm.Cluster{{SimpleBlock: blocks}}
	var input bytes.Buffer
	require.NoError(t, ebml.Marshal(&doc, &input))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f, _, err := r.FormFile("file")
		if err != nil {
			t.Error(err)
			return
		}
		defer f.Close()
		wav, err := io.ReadAll(f)
		if err != nil || len(wav) != 44+120*16000*2 {
			t.Errorf("unexpected WAV length %d, error %v", len(wav), err)
			return
		}
		if binary.LittleEndian.Uint16(wav[22:]) != 1 || binary.LittleEndian.Uint32(wav[24:]) != 16000 {
			t.Error("expected 16 kHz mono")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"text":"ok"}`))
	}))
	defer server.Close()
	text, err := Transcribe(t.Context(), ai.ProviderConfig{Endpoint: server.URL, APIKey: "test"}, input.Bytes(), "audio/webm;codecs=opus")
	require.NoError(t, err)
	require.Equal(t, "ok", text)

	doc.Segment.Cluster[0].SimpleBlock = append(doc.Segment.Cluster[0].SimpleBlock, blocks[0])
	input.Reset()
	require.NoError(t, ebml.Marshal(&doc, &input))
	_, err = Transcribe(t.Context(), ai.ProviderConfig{}, input.Bytes(), "audio/webm")
	require.ErrorIs(t, err, audiollm.ErrUnsupportedAudio)
	require.ErrorContains(t, err, "120 seconds")
}

func TestASRInputErrors(t *testing.T) {
	for code, want := range map[int]string{400: "16-bit PCM WAV", 413: "8 MiB", 401: ""} {
		t.Run(http.StatusText(code), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(code)
				_, _ = w.Write([]byte(`{"error":{"message":"private upstream detail"}}`))
			}))
			defer server.Close()
			_, err := Transcribe(t.Context(), ai.ProviderConfig{Endpoint: server.URL, APIKey: "test"}, []byte("RIFF"), "audio/wav")
			require.Error(t, err)
			if want == "" {
				require.Equal(t, code, ai.ClassifyFailure(err).Status)
				return
			}
			require.ErrorIs(t, err, audiollm.ErrUnsupportedAudio)
			require.ErrorContains(t, err, want)
			require.NotContains(t, err.Error(), "private upstream detail")
		})
	}
}

func TestRetriesTransientFailure(t *testing.T) {
	var calls int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		require.Equal(t, "/gateway/v1/tools/asr", r.URL.Path)
		require.Equal(t, "Bearer test", r.Header.Get("Authorization"))
		file, header, err := r.FormFile("file")
		require.NoError(t, err)
		defer file.Close()
		require.Empty(t, r.MultipartForm.Value)
		require.Equal(t, "audio.wav", header.Filename)
		require.Equal(t, "application/octet-stream", header.Header.Get("Content-Type"))
		data, err := io.ReadAll(file)
		require.NoError(t, err)
		require.Equal(t, "RIFF", string(data))
		w.Header().Set("Content-Type", "application/json")
		if calls == 1 {
			w.Header().Set("Retry-After-Ms", "1")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":{"message":"busy"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"text":"ok"}`))
	}))
	defer server.Close()
	text, err := Transcribe(t.Context(), ai.ProviderConfig{Endpoint: server.URL + "/gateway/v1/", APIKey: "test"}, []byte("RIFF"), "audio/wav")
	require.NoError(t, err)
	require.Equal(t, "ok", text)
	require.Equal(t, 2, calls)
}

func TestSingleAttemptSkipsRetry(t *testing.T) {
	var calls int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"error":{"message":"busy"}}`))
	}))
	defer server.Close()
	ctx := ai.WithSingleAttempt(t.Context())
	_, err := Transcribe(ctx, ai.ProviderConfig{Endpoint: server.URL, APIKey: "test"}, []byte("RIFF"), "audio/wav")
	require.Error(t, err)
	require.Equal(t, http.StatusServiceUnavailable, ai.ClassifyFailure(err).Status)
	require.Equal(t, 1, calls)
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
