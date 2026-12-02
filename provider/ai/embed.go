package ai

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/openai/openai-go/v3"
	"github.com/pkg/errors"
	"google.golang.org/genai"
)

// EmbeddingPurpose says what an embedded text is for. Some providers embed a
// search query differently from the documents it is compared with.
type EmbeddingPurpose int

const (
	// EmbeddingDocument is a text to be found: a memo.
	EmbeddingDocument EmbeddingPurpose = iota
	// EmbeddingQuery is a text to search with.
	EmbeddingQuery
)

// Embed returns one embedding per text, in the order of texts. Every
// embedding has the same, non-zero length.
func Embed(ctx context.Context, cfg ProviderConfig, model string, texts []string, purpose EmbeddingPurpose) ([][]float32, error) {
	if len(texts) == 0 {
		return nil, nil
	}
	spec, _ := LookupSpec(cfg.Type)
	if !spec.Supports(CapabilityEmbedding) {
		return nil, errors.Wrap(ErrCapabilityUnsupported, "embedding")
	}
	client := NewHTTPClient(60 * time.Second)
	var (
		embeddings [][]float32
		err        error
	)
	switch spec.Protocol {
	case ProtocolOpenAI:
		embeddings, err = embedOpenAI(ctx, cfg, client, model, texts)
	case ProtocolGemini:
		embeddings, err = embedGemini(ctx, cfg, client, model, texts, purpose)
	default:
		return nil, errors.Wrap(ErrCapabilityUnsupported, "embedding")
	}
	if err != nil {
		return nil, err
	}
	if err := checkEmbeddings(embeddings, len(texts)); err != nil {
		return nil, err
	}
	return embeddings, nil
}

func embedOpenAI(ctx context.Context, cfg ProviderConfig, client *http.Client, model string, texts []string) ([][]float32, error) {
	sdk, err := NewOpenAIClient(cfg, client)
	if err != nil {
		return nil, err
	}
	resp, err := sdk.Embeddings.New(ctx, openai.EmbeddingNewParams{
		Model:          model,
		Input:          openai.EmbeddingNewParamsInputUnion{OfArrayOfStrings: texts},
		EncodingFormat: openai.EmbeddingNewParamsEncodingFormatFloat,
	}, RequestOptions(ctx)...)
	if err != nil {
		return nil, err
	}
	if len(resp.Data) != len(texts) {
		return nil, errors.Wrap(ErrUnusableResponse, "embedding count does not match input count")
	}
	// Each embedding names the input it belongs to; the list need not be in order.
	embeddings := make([][]float32, len(texts))
	for _, data := range resp.Data {
		if data.Index < 0 || int(data.Index) >= len(texts) || embeddings[data.Index] != nil {
			return nil, errors.Wrap(ErrUnusableResponse, "embedding index is out of range or repeated")
		}
		values := make([]float32, len(data.Embedding))
		for i, value := range data.Embedding {
			values[i] = float32(value)
		}
		embeddings[data.Index] = values
	}
	return embeddings, nil
}

func embedGemini(ctx context.Context, cfg ProviderConfig, client *http.Client, model string, texts []string, purpose EmbeddingPurpose) ([][]float32, error) {
	sdk, err := NewGeminiClient(ctx, cfg, client)
	if err != nil {
		return nil, err
	}
	contents := make([]*genai.Content, len(texts))
	for i, text := range texts {
		contents[i] = genai.NewContentFromText(text, genai.RoleUser)
	}
	taskType := "RETRIEVAL_DOCUMENT"
	if purpose == EmbeddingQuery {
		taskType = "RETRIEVAL_QUERY"
	}
	resp, err := sdk.Models.EmbedContent(ctx, strings.TrimPrefix(model, "models/"), contents, &genai.EmbedContentConfig{TaskType: taskType})
	if err != nil {
		return nil, err
	}
	if len(resp.Embeddings) != len(texts) {
		return nil, errors.Wrap(ErrUnusableResponse, "embedding count does not match input count")
	}
	embeddings := make([][]float32, len(texts))
	for i, embedding := range resp.Embeddings {
		if embedding == nil {
			return nil, errors.Wrap(ErrUnusableResponse, "embedding is missing")
		}
		embeddings[i] = embedding.Values
	}
	return embeddings, nil
}

// checkEmbeddings rejects a response whose embeddings are missing, empty, all
// zero, or of different lengths, since none of those can be compared.
func checkEmbeddings(embeddings [][]float32, count int) error {
	if len(embeddings) != count {
		return errors.Wrap(ErrUnusableResponse, "embedding count does not match input count")
	}
	for _, embedding := range embeddings {
		if len(embedding) == 0 {
			return errors.Wrap(ErrUnusableResponse, "embedding is empty")
		}
		if len(embedding) != len(embeddings[0]) {
			return errors.Wrap(ErrUnusableResponse, "embeddings differ in length")
		}
		if !slices.ContainsFunc(embedding, func(value float32) bool { return value != 0 }) {
			return errors.Wrap(ErrUnusableResponse, "embedding is zero")
		}
	}
	return nil
}
