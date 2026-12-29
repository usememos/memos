package ai

import (
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/pkg/errors"

	storepb "github.com/usememos/memos/proto/gen/store"
)

// Length limits for AI model identifiers and transcription hints.
const (
	maxAIModelLength               = 256
	maxTranscriptionLanguageLength = 32
	maxTranscriptionPromptLength   = 4096
)

// TypeFromStore returns the provider type of a stored provider type.
func TypeFromStore(providerType storepb.AIProviderType) ProviderType {
	return ProviderType(providerType.String())
}

// ProviderFromStore returns the callable form of a stored provider, with its
// endpoint resolved to the type's default when empty.
func ProviderFromStore(provider *storepb.AIProviderConfig) ProviderConfig {
	return ProviderConfig{
		ID:       provider.GetId(),
		Title:    provider.GetTitle(),
		Type:     TypeFromStore(provider.GetType()),
		Endpoint: ResolveEndpoint(provider),
		APIKey:   provider.GetApiKey(),
	}
}

// ResolveEndpoint returns the endpoint a provider's requests go to: its own, or its type's default.
func ResolveEndpoint(provider *storepb.AIProviderConfig) string {
	spec, _ := LookupSpec(TypeFromStore(provider.GetType()))
	if endpoint := normalizeEndpoint(spec, provider.GetEndpoint()); endpoint != "" {
		return endpoint
	}
	return spec.DefaultEndpoint
}

// normalizeEndpoint returns the base URL a configured endpoint stands for.
//
// An address without a path names where the service runs, not where its API
// starts, so it takes the path of the type's default: http://host:11434 is
// Ollama at http://host:11434/v1. The Anthropic Messages API adds /v1 itself,
// so a trailing /v1 is dropped there. Anything else is the administrator's
// choice and is kept.
func normalizeEndpoint(spec ProviderSpec, endpoint string) string {
	endpoint = strings.TrimRight(strings.TrimSpace(endpoint), "/")
	// A query or fragment, even an empty one, would end up holding the path.
	parsed, err := url.Parse(endpoint)
	if err != nil || parsed.Host == "" || strings.ContainsAny(endpoint, "?#") {
		return endpoint
	}
	if spec.Protocol == ProtocolAnthropic && strings.HasSuffix(parsed.Path, "/v1") {
		endpoint = strings.TrimRight(strings.TrimSuffix(endpoint, "/v1"), "/")
		parsed.Path = strings.TrimRight(strings.TrimSuffix(parsed.Path, "/v1"), "/")
	}
	if parsed.Path != "" {
		return endpoint
	}
	if defaultURL, err := url.Parse(spec.DefaultEndpoint); err == nil {
		endpoint += defaultURL.Path
	}
	return endpoint
}

// NormalizeSetting trims provider and model configuration fields and stores
// each endpoint as the base URL its requests use. An endpoint equal to its
// type's default is cleared, so a provider follows the default if it ever
// moves. DeepSeek transcription stores only its fixed model and provider ID.
// It never generates IDs or copies secrets.
func NormalizeSetting(setting *storepb.InstanceAISetting) {
	if setting == nil {
		return
	}
	if cfg := setting.Transcription; cfg != nil {
		cfg.ProviderId = strings.TrimSpace(cfg.ProviderId)
		cfg.Model = strings.TrimSpace(cfg.Model)
		cfg.Language = strings.TrimSpace(cfg.Language)
		cfg.Prompt = strings.TrimSpace(cfg.Prompt)
	}
	for _, provider := range setting.Providers {
		if provider == nil {
			continue
		}
		provider.Id = strings.TrimSpace(provider.Id)
		provider.Title = strings.TrimSpace(provider.Title)
		// An unknown type has no default, so its endpoint is only trimmed.
		spec, _ := LookupSpec(TypeFromStore(provider.Type))
		provider.Endpoint = normalizeEndpoint(spec, provider.Endpoint)
		if provider.Endpoint == spec.DefaultEndpoint {
			provider.Endpoint = ""
		}
		if cfg := setting.Transcription; cfg != nil && cfg.ProviderId == provider.Id && spec.Type == ProviderDeepSeek {
			cfg.Model = deepSeekASRModel
			cfg.Language = ""
			cfg.Prompt = ""
		}
	}
	if cfg := setting.TextGeneration; cfg != nil {
		cfg.ProviderId = strings.TrimSpace(cfg.ProviderId)
		cfg.Model = strings.TrimSpace(cfg.Model)
	}
	if cfg := setting.Embedding; cfg != nil {
		cfg.ProviderId = strings.TrimSpace(cfg.ProviderId)
		cfg.Model = strings.TrimSpace(cfg.Model)
	}
}

// ValidateSetting checks the configured providers and feature models.
func ValidateSetting(setting *storepb.InstanceAISetting) error {
	if setting == nil {
		return errors.New("AI setting is required")
	}
	providerTypes := make(map[string]ProviderSpec, len(setting.Providers))
	for i, provider := range setting.Providers {
		if provider == nil {
			return errors.Errorf("providers[%d] must not be null", i)
		}
		if provider.Id == "" {
			return errors.Errorf("providers[%d].id is required", i)
		}
		if _, seen := providerTypes[provider.Id]; seen {
			return errors.Errorf("duplicate provider ID %q", provider.Id)
		}
		if provider.Title == "" {
			return errors.Errorf("provider %q title is required", provider.Id)
		}
		spec, ok := LookupSpec(TypeFromStore(provider.Type))
		if !ok {
			return errors.Errorf("provider %q has unsupported type", provider.Id)
		}
		if spec.DefaultEndpoint == "" && provider.Endpoint == "" {
			return errors.Errorf("provider %q endpoint is required", provider.Id)
		}
		if ValidateEndpoint(provider.Endpoint) != nil {
			return errors.Errorf("provider %q endpoint must be an http or https URL without a query or fragment", provider.Id)
		}
		if spec.APIKeyRequired && provider.ApiKey == "" {
			return errors.Errorf("provider %q API key is required", provider.Id)
		}
		providerTypes[provider.Id] = spec
	}

	if cfg := setting.TextGeneration; cfg != nil {
		if err := validateModelSelection("text_generation", CapabilityTextGeneration, cfg.ProviderId, cfg.Model, providerTypes); err != nil {
			return err
		}
	}
	if cfg := setting.Embedding; cfg != nil {
		if err := validateModelSelection("embedding", CapabilityEmbedding, cfg.ProviderId, cfg.Model, providerTypes); err != nil {
			return err
		}
	}
	if cfg := setting.Transcription; cfg != nil {
		if err := validateModelSelection("transcription", CapabilityTranscription, cfg.ProviderId, cfg.Model, providerTypes); err != nil {
			return err
		}
		if providerTypes[cfg.ProviderId].Type == ProviderDeepSeek && (cfg.Model != deepSeekASRModel || cfg.Language != "" || cfg.Prompt != "") {
			return errors.New("DeepSeek transcription requires the asr model without language or prompt")
		}
		if utf8.RuneCountInString(cfg.Language) > maxTranscriptionLanguageLength {
			return errors.Errorf("transcription language is too long; maximum length is %d characters", maxTranscriptionLanguageLength)
		}
		if utf8.RuneCountInString(cfg.Prompt) > maxTranscriptionPromptLength {
			return errors.Errorf("transcription prompt is too long; maximum length is %d characters", maxTranscriptionPromptLength)
		}
	}
	return nil
}

// validateModelSelection checks a capability's provider and model. A capability that is set is on,
// so it needs both: leaving the capability unset is how it is turned off.
func validateModelSelection(field string, capability Capability, providerID, model string, providers map[string]ProviderSpec) error {
	if providerID == "" {
		return errors.Errorf("%s provider_id is required", field)
	}
	spec, ok := providers[providerID]
	if !ok {
		return errors.Errorf("%s provider_id %q does not reference any configured provider", field, providerID)
	}
	if !spec.Supports(capability) {
		return errors.Errorf("provider %q cannot be used for %s", providerID, field)
	}
	if model == "" || len(model) > maxAIModelLength {
		return errors.Errorf("%s model must be between 1 and %d bytes", field, maxAIModelLength)
	}
	return nil
}
