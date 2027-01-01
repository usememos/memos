package gemini_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/at-wat/ebml-go"
	"github.com/at-wat/ebml-go/webm"
	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/provider/ai"
	"github.com/usememos/memos/provider/ai/audiollm"
	audiollmgemini "github.com/usememos/memos/provider/ai/audiollm/gemini"
)

func TestGenerateFromAudio(t *testing.T) {
	t.Parallel()

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, http.MethodPost, r.Method)
		require.Equal(t, "/v1beta/models/gemini-2.5-flash:generateContent", r.URL.Path)
		require.Equal(t, "test-key", r.Header.Get("x-goog-api-key"))
		require.Equal(t, "application/json", r.Header.Get("Content-Type"))

		var request struct {
			Contents []struct {
				Parts []struct {
					Text       string `json:"text"`
					InlineData *struct {
						MIMEType string `json:"mimeType"`
						Data     string `json:"data"`
					} `json:"inlineData"`
				} `json:"parts"`
			} `json:"contents"`
			GenerationConfig map[string]json.Number `json:"generationConfig"`
		}
		require.NoError(t, json.NewDecoder(r.Body).Decode(&request))
		require.Len(t, request.Contents, 1)
		require.Len(t, request.Contents[0].Parts, 2)
		require.NotNil(t, request.Contents[0].Parts[0].InlineData)
		require.Equal(t, "audio/mp3", request.Contents[0].Parts[0].InlineData.MIMEType)
		audio, err := base64.StdEncoding.DecodeString(request.Contents[0].Parts[0].InlineData.Data)
		require.NoError(t, err)
		require.Equal(t, "audio bytes", string(audio))
		require.Equal(t, "transcribe please", request.Contents[0].Parts[1].Text)
		require.Equal(t, json.Number("0"), request.GenerationConfig["temperature"])

		w.Header().Set("Content-Type", "application/json")
		require.NoError(t, json.NewEncoder(w).Encode(map[string]any{
			"candidates": []map[string]any{
				{
					"finishReason": "STOP",
					"content": map[string]any{
						"parts": []map[string]string{{"text": "hello from gemini"}},
					},
				},
			},
		}))
	}))
	defer server.Close()

	model, err := audiollmgemini.New(ai.ProviderConfig{
		Type:     ai.ProviderGemini,
		Endpoint: server.URL + "/v1beta",
		APIKey:   "test-key",
	}, audiollm.ApplyOptions(nil))
	require.NoError(t, err)

	temp := float32(0)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	resp, err := model.GenerateFromAudio(ctx, audiollm.Request{
		Model:        "models/gemini-2.5-flash",
		ContentType:  "audio/mpeg",
		Audio:        strings.NewReader("audio bytes"),
		Instructions: "transcribe please",
		Temperature:  &temp,
	})
	require.NoError(t, err)
	require.Equal(t, "hello from gemini", resp.Text)
	require.Equal(t, audiollm.FinishStop, resp.FinishReason)
}

func TestGenerateFromAudioRejectsUnsupportedContentType(t *testing.T) {
	t.Parallel()

	model, err := audiollmgemini.New(ai.ProviderConfig{
		Type:     ai.ProviderGemini,
		Endpoint: "https://example.com/v1beta",
		APIKey:   "test-key",
	}, audiollm.ApplyOptions(nil))
	require.NoError(t, err)

	_, err = model.GenerateFromAudio(context.Background(), audiollm.Request{
		Model:        "gemini-2.5-flash",
		ContentType:  "video/mp4",
		Audio:        strings.NewReader("video bytes"),
		Instructions: "transcribe please",
	})
	require.Error(t, err)
	require.Contains(t, err.Error(), "not supported by Gemini")
}

func TestGenerateFromAudioTranscodesVideoWebM(t *testing.T) {
	t.Parallel()

	head := make([]byte, 19)
	copy(head, "OpusHead")
	head[8], head[9] = 1, 1
	doc := struct{ Segment webm.Segment }{}
	doc.Segment.Tracks.TrackEntry = []webm.TrackEntry{{
		TrackNumber:  1,
		TrackType:    2,
		CodecID:      "A_OPUS",
		CodecPrivate: head,
		Audio:        &webm.Audio{Channels: 1, SamplingFrequency: 48000},
	}}
	doc.Segment.Cluster = []webm.Cluster{{
		SimpleBlock: []ebml.Block{{TrackNumber: 1, Data: [][]byte{{0xf8, 0xff, 0xfe}}}},
	}}
	var webmBytes bytes.Buffer
	require.NoError(t, ebml.Marshal(&doc, &webmBytes))

	for _, contentType := range []string{"video/webm", "VIDEO/WEBM; codecs=opus"} {
		t.Run(contentType, func(t *testing.T) {
			t.Parallel()

			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var request struct {
					Contents []struct {
						Parts []struct {
							InlineData *struct {
								MIMEType string `json:"mimeType"`
								Data     string `json:"data"`
							} `json:"inlineData"`
						} `json:"parts"`
					} `json:"contents"`
				}
				require.NoError(t, json.NewDecoder(r.Body).Decode(&request))
				inline := request.Contents[0].Parts[0].InlineData
				require.NotNil(t, inline)
				require.Equal(t, "audio/wav", inline.MIMEType)
				wav, err := base64.StdEncoding.DecodeString(inline.Data)
				require.NoError(t, err)
				require.True(t, bytes.HasPrefix(wav, []byte("RIFF")))

				w.Header().Set("Content-Type", "application/json")
				require.NoError(t, json.NewEncoder(w).Encode(map[string]any{
					"candidates": []map[string]any{{
						"finishReason": "STOP",
						"content":      map[string]any{"parts": []map[string]string{{"text": "ok"}}},
					}},
				}))
			}))
			defer server.Close()

			model, err := audiollmgemini.New(ai.ProviderConfig{
				Type:     ai.ProviderGemini,
				Endpoint: server.URL + "/v1beta",
				APIKey:   "test-key",
			}, audiollm.ApplyOptions(nil))
			require.NoError(t, err)

			resp, err := model.GenerateFromAudio(context.Background(), audiollm.Request{
				Model:        "gemini-2.5-flash",
				ContentType:  contentType,
				Audio:        bytes.NewReader(webmBytes.Bytes()),
				Instructions: "transcribe please",
			})
			require.NoError(t, err)
			require.Equal(t, "ok", resp.Text)
		})
	}
}

type countingZeroReader struct {
	remaining int
	readBytes int
}

func (r *countingZeroReader) Read(p []byte) (int, error) {
	if r.remaining <= 0 {
		return 0, io.EOF
	}
	n := min(len(p), r.remaining)
	clear(p[:n])
	r.remaining -= n
	r.readBytes += n
	return n, nil
}

func TestGenerateFromAudioBoundsReadAndWebMDecode(t *testing.T) {
	t.Parallel()

	model, err := audiollmgemini.New(ai.ProviderConfig{
		Type:     ai.ProviderGemini,
		Endpoint: "https://example.com/v1beta",
		APIKey:   "test-key",
	}, audiollm.ApplyOptions(nil))
	require.NoError(t, err)

	const maxInline = 14 * 1024 * 1024

	t.Run("unsupported content type reads zero bytes", func(t *testing.T) {
		r := &countingZeroReader{remaining: 4096}
		_, err := model.GenerateFromAudio(context.Background(), audiollm.Request{
			Model:        "gemini-2.5-flash",
			ContentType:  "video/mp4",
			Audio:        r,
			Instructions: "transcribe please",
		})
		require.ErrorIs(t, err, audiollm.ErrUnsupportedAudio)
		require.Equal(t, 0, r.readBytes)
	})

	t.Run("oversized non-webm stops reading past inline limit", func(t *testing.T) {
		r := &countingZeroReader{remaining: maxInline + 1024*1024}
		_, err := model.GenerateFromAudio(context.Background(), audiollm.Request{
			Model:        "gemini-2.5-flash",
			ContentType:  "audio/mp3",
			Audio:        r,
			Instructions: "transcribe please",
		})
		require.ErrorIs(t, err, audiollm.ErrUnsupportedAudio)
		require.LessOrEqual(t, r.readBytes, maxInline+1)
	})

	t.Run("oversized webm aborts before decoding trailing corrupt packet", func(t *testing.T) {
		head := make([]byte, 19)
		copy(head, "OpusHead")
		head[8], head[9] = 1, 2
		binary.LittleEndian.PutUint16(head[10:], 0)

		// Each stereo 48 kHz 20 ms silence packet decodes to 960 * 2 * 2 = 3840 bytes.
		// 3824 packets exceed 14 MiB; a trailing invalid packet must never be reached.
		silence := ebml.Block{TrackNumber: 1, Data: [][]byte{{0xf8, 0xff, 0xfe}}}
		blocks := make([]ebml.Block, 0, 3825)
		for range 3824 {
			blocks = append(blocks, silence)
		}
		blocks = append(blocks, ebml.Block{TrackNumber: 1, Data: [][]byte{{0xff}}})

		doc := struct{ Segment webm.Segment }{}
		doc.Segment.Tracks.TrackEntry = []webm.TrackEntry{{
			TrackNumber:  1,
			TrackType:    2,
			CodecID:      "A_OPUS",
			CodecPrivate: head,
			Audio:        &webm.Audio{Channels: 2, SamplingFrequency: 48000},
		}}
		doc.Segment.Cluster = []webm.Cluster{{SimpleBlock: blocks}}

		var input bytes.Buffer
		require.NoError(t, ebml.Marshal(&doc, &input))

		_, err := model.GenerateFromAudio(context.Background(), audiollm.Request{
			Model:        "gemini-2.5-flash",
			ContentType:  "audio/webm; codecs=opus",
			Audio:        bytes.NewReader(input.Bytes()),
			Instructions: "transcribe please",
		})
		require.ErrorIs(t, err, audiollm.ErrUnsupportedAudio)
	})
}
