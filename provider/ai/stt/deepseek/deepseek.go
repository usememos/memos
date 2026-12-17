// Package deepseek calls DeepSeek's dedicated speech recognition endpoint.
// See https://api-docs.deepseek.com/guides/asr/
package deepseek

import (
	"bytes"
	"context"
	"mime"
	"mime/multipart"
	"strings"

	"github.com/openai/openai-go/v3/option"
	"github.com/pkg/errors"

	"github.com/usememos/memos/provider/ai"
	"github.com/usememos/memos/provider/ai/audio"
	"github.com/usememos/memos/provider/ai/audiollm"
	"github.com/usememos/memos/provider/ai/stt"
)

const maxAudioBytes = 8 << 20

var errTooLarge = errors.Wrap(audiollm.ErrUnsupportedAudio, "DeepSeek accepts up to 8 MiB after conversion")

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
		wav, err := audio.WebMOpusToWAVWithLimit(data, maxAudioBytes)
		if errors.Is(err, audio.ErrWAVTooLarge) {
			return "", errTooLarge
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
	cfg.Endpoint = strings.TrimSuffix(strings.TrimRight(cfg.Endpoint, "/"), "/v1")
	client, err := ai.NewOpenAIClient(cfg, stt.ApplyOptions(nil).HTTPClient)
	if err != nil {
		return "", err
	}
	var result struct {
		Text *string `json:"text"`
	}
	err = client.Post(ctx, "v1/tools/asr", nil, &result, option.WithRequestBody(form.FormDataContentType(), body.Bytes()), option.WithMaxRetries(0))
	if err != nil {
		return "", err
	}
	if result.Text == nil {
		return "", errors.New("DeepSeek ASR response missing text")
	}
	return *result.Text, nil
}
