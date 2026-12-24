// Package deepseek calls DeepSeek's dedicated speech recognition endpoint.
// See https://api-docs.deepseek.com/guides/asr/
package deepseek

import (
	"bytes"
	"context"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"strings"

	"github.com/openai/openai-go/v3/option"
	"github.com/pkg/errors"

	"github.com/usememos/memos/provider/ai"
	"github.com/usememos/memos/provider/ai/audio"
	"github.com/usememos/memos/provider/ai/audiollm"
	"github.com/usememos/memos/provider/ai/stt"
)

const maxAudioBytes = 8 << 20

var errTooLong = errors.Wrap(audiollm.ErrUnsupportedAudio, "DeepSeek accepts recordings up to 120 seconds; shorten the recording")
var errTooLarge = errors.Wrap(audiollm.ErrUnsupportedAudio, "DeepSeek accepts up to 8 MiB after conversion")

// A proxy may already include /v1 in its base path. A host named v1 still needs it.
func asrPath(endpoint string) string {
	u, err := url.Parse(endpoint)
	if err == nil && strings.HasSuffix(strings.TrimRight(u.EscapedPath(), "/"), "/v1") {
		return "tools/asr"
	}
	return "v1/tools/asr"
}

// Transcribe sends one recording. DeepSeek detects the language and accepts
// only a file, with no model, language or prompt fields.
func Transcribe(ctx context.Context, cfg ai.ProviderConfig, data []byte, contentType string) (string, error) {
	filename := "audio.wav"
	mediaType, _, err := mime.ParseMediaType(contentType)
	if err != nil {
		return "", audiollm.ErrUnsupportedAudio
	}
	switch mediaType {
	case "audio/webm", "video/webm":
		wav, err := audio.WebMOpusToSpeechWAV(data, 120)
		if errors.Is(err, audio.ErrWAVTooLarge) {
			return "", errTooLong
		}
		if err != nil {
			return "", errors.Wrap(audiollm.ErrUnsupportedAudio, "expected WebM/Opus")
		}
		data = wav
	case "audio/ogg":
		filename = "audio.ogg"
	case "audio/wav", "audio/x-wav":
	default:
		return "", errors.Wrap(audiollm.ErrUnsupportedAudio, "DeepSeek requires PCM WAV, Ogg Opus or WebM Opus")
	}
	if len(data) > maxAudioBytes {
		return "", errTooLarge
	}

	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	file, err := form.CreateFormFile("file", filename)
	if err != nil {
		return "", err
	}
	if _, err = file.Write(data); err != nil {
		return "", err
	}
	if err = form.Close(); err != nil {
		return "", err
	}

	// Reuse the authenticated client and error classification, but not the
	// OpenAI /audio/transcriptions wire format.
	client, err := ai.NewOpenAIClient(cfg, stt.ApplyOptions(nil).HTTPClient)
	if err != nil {
		return "", err
	}
	var result struct {
		Text *string `json:"text"`
	}
	err = client.Post(ctx, asrPath(cfg.Endpoint), nil, &result,
		append(ai.RequestOptions(ctx), option.WithRequestBody(form.FormDataContentType(), body.Bytes()))...)
	if err != nil {
		switch ai.ClassifyFailure(err).Status {
		case http.StatusRequestEntityTooLarge:
			return "", errTooLarge
		case http.StatusBadRequest:
			return "", errors.Wrap(audiollm.ErrUnsupportedAudio, "DeepSeek could not read this recording; use 16-bit PCM WAV or Ogg Opus up to 120 seconds")
		}
		return "", err
	}
	if result.Text == nil {
		return "", errors.New("DeepSeek ASR response missing text")
	}
	return *result.Text, nil
}
