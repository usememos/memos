package api

import (
	"bytes"
	"context"
	"mime"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/pkg/errors"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/usememos/memos/internal/ratelimit"
	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/provider/ai"
	"github.com/usememos/memos/provider/ai/audiollm"
	audiollmgemini "github.com/usememos/memos/provider/ai/audiollm/gemini"
	"github.com/usememos/memos/provider/ai/stt"
	"github.com/usememos/memos/provider/ai/stt/deepseek"
	sttopenai "github.com/usememos/memos/provider/ai/stt/openai"
)

const (
	maxTranscriptionAudioSizeBytes = 25 * MebiByte
	maxTranscriptionFilenameLength = 255
)

var supportedTranscriptionContentTypes = map[string]bool{
	"audio/aac":    true,
	"audio/aiff":   true,
	"audio/flac":   true,
	"audio/mpeg":   true,
	"audio/mp3":    true,
	"audio/mp4":    true,
	"audio/mpga":   true,
	"audio/ogg":    true,
	"audio/wav":    true,
	"audio/x-wav":  true,
	"audio/x-flac": true,
	"audio/x-m4a":  true,
	"audio/webm":   true,
	"video/mp4":    true,
	"video/mpeg":   true,
	"video/webm":   true,
}

// Transcribe transcribes an audio file using an instance AI provider.
func (s *APIService) Transcribe(ctx context.Context, request *apipb.TranscribeRequest) (*apipb.TranscribeResponse, error) {
	user, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user: %v", err)
	}
	if user == nil {
		return nil, status.Errorf(codes.Unauthenticated, "user not authenticated")
	}
	if err := s.throttleAndCharge(ratelimit.ScopeTranscribeUser, userKey(user.ID), 1); err != nil {
		return nil, err
	}

	if request.Audio == nil {
		return nil, status.Errorf(codes.InvalidArgument, "audio is required")
	}
	if request.Audio.GetUri() != "" {
		return nil, status.Errorf(codes.InvalidArgument, "audio uri is not supported")
	}
	content := request.Audio.GetContent()
	if len(content) == 0 {
		return nil, status.Errorf(codes.InvalidArgument, "audio content is required")
	}
	if len(content) > maxTranscriptionAudioSizeBytes {
		return nil, status.Errorf(codes.InvalidArgument, "audio file is too large; maximum size is 25 MiB")
	}
	filename := strings.TrimSpace(request.Audio.GetFilename())
	if utf8.RuneCountInString(filename) > maxTranscriptionFilenameLength {
		return nil, status.Errorf(codes.InvalidArgument, "filename is too long; maximum length is %d characters", maxTranscriptionFilenameLength)
	}
	contentType := strings.TrimSpace(request.Audio.GetContentType())
	if contentType == "" {
		contentType = detectTranscriptionContentType(content)
	}
	if !isSupportedTranscriptionContentType(contentType) {
		return nil, status.Errorf(codes.InvalidArgument, "audio content type %q is not supported", contentType)
	}

	aiSetting, err := s.Store.GetInstanceAISetting(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get AI setting: %v", err)
	}
	persisted := aiSetting.GetTranscription()

	providerID := persisted.GetProviderId()
	if providerID == "" || persisted.GetModel() == "" {
		return nil, status.Errorf(codes.FailedPrecondition, "transcription is not configured")
	}

	provider, err := s.resolveAIProvider(aiSetting, providerID)
	if err != nil {
		return nil, err
	}

	text, err := s.transcribeAudio(ctx, provider, persisted, content, filename, contentType)
	if err != nil {
		if _, ok := status.FromError(err); ok {
			return nil, err
		}
		if errors.Is(err, audiollm.ErrUnsupportedAudio) {
			return nil, status.Errorf(codes.InvalidArgument, "failed to transcribe audio: %v", err)
		}
		if ctx.Err() != nil {
			return nil, status.FromContextError(ctx.Err()).Err()
		}
		// The caller gets a fixed message and a reason; the provider's own words stay out of the response.
		failure := ai.ClassifyFailure(err)
		logAIFailure("transcribe", provider, persisted.GetModel(), failure)
		return nil, newAIFailureError("failed to transcribe audio: ", provider, failure)
	}
	return &apipb.TranscribeResponse{Text: text}, nil
}

func (s *APIService) transcribeAudio(ctx context.Context, provider ai.ProviderConfig, persisted *storepb.TranscriptionConfig, content []byte, filename, contentType string) (string, error) {
	model := persisted.GetModel()
	// An unknown type has an empty spec, which supports nothing.
	spec, _ := ai.LookupSpec(provider.Type)
	if !spec.Supports(ai.CapabilityTranscription) {
		return "", status.Errorf(codes.FailedPrecondition, "provider type %q cannot transcribe", provider.Type)
	}
	if provider.Type == ai.ProviderDeepSeek {
		return deepseek.Transcribe(ctx, provider, content, contentType)
	}
	switch spec.Protocol {
	case ai.ProtocolOpenAI:
		return s.transcribeViaSTT(ctx, provider, persisted, model, content, filename, contentType)
	case ai.ProtocolGemini:
		return s.transcribeViaAudioLLM(ctx, provider, persisted, model, content, contentType)
	default:
		return "", status.Errorf(codes.FailedPrecondition, "provider type %q cannot transcribe", provider.Type)
	}
}

func (*APIService) transcribeViaSTT(
	ctx context.Context,
	provider ai.ProviderConfig,
	persisted *storepb.TranscriptionConfig,
	model string,
	content []byte,
	filename string,
	contentType string,
) (string, error) {
	transcriber, err := sttopenai.New(provider, stt.ApplyOptions(nil))
	if err != nil {
		return "", errors.Wrap(err, "failed to create STT transcriber")
	}
	resp, err := transcriber.Transcribe(ctx, stt.Request{
		Audio:       bytes.NewReader(content),
		Size:        int64(len(content)),
		Filename:    filename,
		ContentType: contentType,
		Model:       model,
		Prompt:      persisted.GetPrompt(),
		Language:    persisted.GetLanguage(),
	})
	if err != nil {
		return "", err
	}
	return resp.Text, nil
}

func (*APIService) transcribeViaAudioLLM(
	ctx context.Context,
	provider ai.ProviderConfig,
	persisted *storepb.TranscriptionConfig,
	model string,
	content []byte,
	contentType string,
) (string, error) {
	m, err := audiollmgemini.New(provider, audiollm.ApplyOptions(nil))
	if err != nil {
		return "", errors.Wrap(err, "failed to create audio LLM")
	}
	resp, err := m.GenerateFromAudio(ctx, audiollm.Request{
		Audio:        bytes.NewReader(content),
		Size:         int64(len(content)),
		ContentType:  contentType,
		Model:        model,
		Instructions: buildTranscriptionInstructions(persisted.GetPrompt(), persisted.GetLanguage()),
	})
	if err != nil {
		return "", err
	}
	if resp.FinishReason != audiollm.FinishStop {
		return "", errors.Errorf("transcription incomplete (finish reason: %s)", resp.FinishReason)
	}
	if strings.TrimSpace(resp.Text) == "" {
		return "", errors.New("transcription response did not include text")
	}
	return resp.Text, nil
}

func buildTranscriptionInstructions(prompt, language string) string {
	parts := []string{
		"Transcribe the audio accurately. Return only the transcript text. " +
			"Do not summarize, explain, or add content that is not spoken.",
	}
	if language = strings.TrimSpace(language); language != "" {
		parts = append(parts, "The input language is "+language+".")
	}
	if prompt = strings.TrimSpace(prompt); prompt != "" {
		parts = append(parts, "Context and spelling hints:\n"+prompt)
	}
	return strings.Join(parts, "\n\n")
}

func (*APIService) resolveAIProvider(setting *storepb.InstanceAISetting, providerID string) (ai.ProviderConfig, error) {
	providers := make([]ai.ProviderConfig, 0, len(setting.GetProviders()))
	for _, provider := range setting.GetProviders() {
		if provider == nil {
			continue
		}
		providers = append(providers, ai.ProviderFromStore(provider))
	}

	provider, err := ai.FindProvider(providers, providerID)
	if err != nil {
		return ai.ProviderConfig{}, status.Errorf(codes.FailedPrecondition, "AI provider is not configured")
	}
	return *provider, nil
}

func detectTranscriptionContentType(content []byte) string {
	switch contentType := http.DetectContentType(content); contentType {
	case "audio/wave":
		return "audio/wav"
	case "application/ogg":
		return "audio/ogg"
	default:
		return contentType
	}
}

func isSupportedTranscriptionContentType(contentType string) bool {
	mediaType, _, err := mime.ParseMediaType(strings.TrimSpace(contentType))
	if err != nil {
		return false
	}
	mediaType = strings.ToLower(mediaType)
	return supportedTranscriptionContentTypes[mediaType]
}

// aiFeatures reports which AI features can be served: a capability counts once it names a
// provider that exists and a model. It is what a signed-in user learns about the AI setting.
func (s *APIService) aiFeatures(ctx context.Context) (*apipb.InstanceProfile_AIFeatures, error) {
	setting, err := s.Store.GetInstanceAISetting(ctx)
	if err != nil {
		return nil, err
	}
	ready := func(providerID, model string) bool {
		if providerID == "" || model == "" {
			return false
		}
		_, err := s.resolveAIProvider(setting, providerID)
		return err == nil
	}
	return &apipb.InstanceProfile_AIFeatures{
		Transcription:  ready(setting.GetTranscription().GetProviderId(), setting.GetTranscription().GetModel()),
		TagSuggestions: ready(setting.GetTextGeneration().GetProviderId(), setting.GetTextGeneration().GetModel()),
		SemanticSearch: ready(setting.GetEmbedding().GetProviderId(), setting.GetEmbedding().GetModel()),
	}, nil
}
