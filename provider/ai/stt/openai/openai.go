// Package openai implements stt.Transcriber against the OpenAI
// /audio/transcriptions endpoint (and any compatible third-party endpoint
// such as Groq Whisper, faster-whisper self-hosted, or Azure Whisper).
package openai

import (
	"bytes"
	"context"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strings"

	"github.com/pkg/errors"

	"github.com/usememos/memos/provider/ai"
	"github.com/usememos/memos/provider/ai/stt"
)

// Transcriber implements stt.Transcriber for OpenAI-compatible STT endpoints.
type Transcriber struct {
	cfg    ai.ProviderConfig
	client *http.Client
}

// New constructs a Transcriber from a provider config.
func New(cfg ai.ProviderConfig, options stt.Options) (*Transcriber, error) {
	if strings.TrimSpace(cfg.Endpoint) == "" {
		return nil, errors.New("provider endpoint is required")
	}
	if err := ai.ValidateEndpoint(cfg.Endpoint); err != nil {
		return nil, err
	}
	if options.HTTPClient == nil {
		options = stt.ApplyOptions(nil)
	}
	return &Transcriber{cfg: cfg, client: options.HTTPClient}, nil
}

// Transcribe sends the audio to /audio/transcriptions.
func (t *Transcriber) Transcribe(ctx context.Context, req stt.Request) (*stt.Response, error) {
	if strings.TrimSpace(req.Model) == "" {
		return nil, errors.New("model is required")
	}
	if req.Audio == nil {
		return nil, errors.New("audio is required")
	}

	filename, contentType, err := normalizeAudioMetadata(req)
	if err != nil {
		return nil, err
	}

	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, err := form.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {multipart.FileContentDisposition("file", filename)},
		"Content-Type":        {contentType},
	})
	if err != nil {
		return nil, err
	}
	if _, err := io.Copy(part, req.Audio); err != nil {
		return nil, err
	}

	fields := map[string]string{"model": req.Model, "prompt": req.Prompt}
	if req.Model == "gpt-transcribe" {
		fields["languages[]"] = req.Language
	} else {
		fields["response_format"] = "json"
		fields["language"] = req.Language
	}
	for name, value := range fields {
		if value == "" {
			continue
		}
		if err := form.WriteField(name, value); err != nil {
			return nil, err
		}
	}
	if err := form.Close(); err != nil {
		return nil, err
	}

	var resp struct {
		Text      string `json:"text"`
		Language  string `json:"language"`
		Languages []struct {
			Code string `json:"code"`
		} `json:"languages"`
	}
	err = ai.PostAudio(ctx, t.client, t.cfg, "audio/transcriptions", form.FormDataContentType(), body.Bytes(), &resp)
	if err != nil {
		return nil, errors.Wrap(err, "failed to send OpenAI transcription request")
	}
	language := resp.Language
	if len(resp.Languages) == 1 {
		language = resp.Languages[0].Code
	}
	return &stt.Response{
		Text:     resp.Text,
		Language: language,
	}, nil
}

func normalizeAudioMetadata(req stt.Request) (string, string, error) {
	filename := strings.TrimSpace(req.Filename)
	if filename == "" {
		filename = "audio"
	}
	contentType := strings.TrimSpace(req.ContentType)
	if contentType == "" {
		contentType = "application/octet-stream"
	} else {
		mediaType, _, err := mime.ParseMediaType(contentType)
		if err != nil {
			return "", "", errors.Wrap(err, "invalid audio content type")
		}
		contentType = mediaType
	}
	filename = strings.NewReplacer("\r", "_", "\n", "_").Replace(filename)
	return filename, contentType, nil
}
