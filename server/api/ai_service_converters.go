package api

import (
	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/provider/ai"
)

func convertAIProviderSpecToProto(spec ai.ProviderSpec) *apipb.AIProviderTypeInfo {
	info := &apipb.AIProviderTypeInfo{
		Type:            apipb.InstanceSetting_AIProviderType(apipb.InstanceSetting_AIProviderType_value[string(spec.Type)]),
		DefaultEndpoint: spec.DefaultEndpoint,
		ApiKeyRequired:  spec.APIKeyRequired,
		ApiKeyUrl:       spec.APIKeyURL,
		Local:           spec.Local,
	}
	for _, capability := range spec.Capabilities {
		info.Capabilities = append(info.Capabilities, &apipb.AICapability{
			Kind:           convertAICapabilityToProto(capability.Capability),
			SuggestedModel: capability.SuggestedModel,
		})
	}
	return info
}

func convertAICapabilityToProto(capability ai.Capability) apipb.AICapabilityKind {
	switch capability {
	case ai.CapabilityTextGeneration:
		return apipb.AICapabilityKind_TEXT_GENERATION
	case ai.CapabilityTranscription:
		return apipb.AICapabilityKind_TRANSCRIPTION
	case ai.CapabilityEmbedding:
		return apipb.AICapabilityKind_EMBEDDING
	default:
		return apipb.AICapabilityKind_AI_CAPABILITY_KIND_UNSPECIFIED
	}
}
