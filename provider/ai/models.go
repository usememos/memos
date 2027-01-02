package ai

import (
	"context"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/pkg/errors"
	"google.golang.org/genai"
)

// maxListedModels bounds a model listing, so a catalog the size of
// OpenRouter's stays a list a person can pick from.
const maxListedModels = 2000

// ListModels returns the model identifiers a provider reports, sorted.
//
// A successful listing proves the endpoint answers and, on providers that
// authenticate the listing, that the key is accepted. It does not prove a
// model can be called.
func ListModels(ctx context.Context, cfg ProviderConfig) ([]string, error) {
	type modelPage struct {
		Data []struct {
			ID wireString `json:"id"`
		} `json:"data"`
		HasMore wireString `json:"has_more"`
		LastID  wireString `json:"last_id"`
	}
	// An unknown type has no protocol and ends in the default case.
	spec, _ := LookupSpec(cfg.Type)
	client := NewHTTPClient(0)
	var models []string
	switch spec.Protocol {
	case ProtocolOpenAI:
		var page modelPage
		if err := request(ctx, client, cfg, "models", "", nil, &page); err != nil {
			return nil, err
		}
		if page.Data == nil {
			return nil, errors.Wrap(ErrUnusableResponse, "missing model list")
		}
		for _, model := range page.Data {
			models = append(models, string(model.ID))
		}
	case ProtocolGemini:
		sdk, err := NewGeminiClient(ctx, cfg, client)
		if err != nil {
			return nil, err
		}
		page, err := sdk.Models.List(ctx, &genai.ListModelsConfig{PageSize: 1000})
		for ; err == nil; page, err = page.Next(ctx) {
			if page.Items == nil && len(models) == 0 {
				return nil, errors.Wrap(ErrUnusableResponse, "missing model list")
			}
			for _, model := range page.Items {
				// Embedding and other models cannot generate content.
				if model != nil && slices.Contains(model.SupportedActions, "generateContent") {
					models = append(models, strings.TrimPrefix(model.Name, "models/"))
				}
			}
			if len(models) >= maxListedModels {
				break
			}
		}
		if err != nil && !errors.Is(err, genai.ErrPageDone) {
			return nil, err
		}
	case ProtocolAnthropic:
		const firstPage = "v1/models?limit=1000"
		path := firstPage
		for len(models) < maxListedModels {
			var page modelPage
			if err := request(ctx, client, cfg, path, "", nil, &page); err != nil {
				return nil, err
			}
			for _, model := range page.Data {
				models = append(models, string(model.ID))
				if len(models) == maxListedModels {
					break
				}
			}
			// Compatible endpoints can omit has_more while providing a cursor.
			if len(page.Data) == 0 || page.LastID == "" || page.HasMore == "false" {
				break
			}
			path = firstPage + "&after_id=" + url.QueryEscape(string(page.LastID))
		}
	default:
		return nil, ErrCapabilityUnsupported
	}
	slices.Sort(models)
	models = slices.Compact(models)
	if len(models) > maxListedModels {
		models = models[:maxListedModels]
	}
	return models, nil
}

// ModelListUnavailable reports whether a failed listing says nothing about the
// key: an OpenAI project key can be allowed to call models but not to list them.
func ModelListUnavailable(cfg ProviderConfig, failure Failure) bool {
	return failure.Status == http.StatusForbidden && cfg.Type == ProviderOpenAI
}
