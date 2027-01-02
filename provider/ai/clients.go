package ai

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/pkg/errors"
	"google.golang.org/genai"
)

// ErrRedirected is returned when a provider endpoint answers with a redirect.
var ErrRedirected = errors.New("provider endpoint redirected the request")

// NewHTTPClient returns the client every provider call uses. A zero timeout
// leaves the deadline to the request context.
//
// It refuses redirects. Go forwards custom key headers such as x-goog-api-key
// to the redirect target, and Authorization to subdomains, so following one
// could hand the key to a host the administrator never configured.
func NewHTTPClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout:       timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return ErrRedirected },
	}
}

type singleAttemptKey struct{}

// WithSingleAttempt marks calls under ctx as interactive checks. Each call makes
// one request instead of retrying, so a refusal is reported at once and a
// sample is uploaded once.
func WithSingleAttempt(ctx context.Context) context.Context {
	return context.WithValue(ctx, singleAttemptKey{}, true)
}

func singleAttempt(ctx context.Context) bool {
	single, ok := ctx.Value(singleAttemptKey{}).(bool)
	return ok && single
}

// ValidateEndpoint reports whether a provider endpoint is a usable http(s) base
// URL. An empty endpoint is valid: it selects the type's default.
//
// A query or fragment would interfere with appending the operation path.
func ValidateEndpoint(endpoint string) error {
	if strings.TrimSpace(endpoint) == "" {
		return nil
	}
	_, err := providerEndpoint(endpoint)
	return err
}

func providerEndpoint(endpoint string) (string, error) {
	endpoint = strings.TrimSpace(endpoint)
	if endpoint == "" {
		return "", errors.New("provider endpoint is required")
	}
	if strings.ContainsAny(endpoint, "?#") {
		return "", errors.New("invalid provider endpoint: remove the query and fragment")
	}
	parsed, err := url.ParseRequestURI(endpoint)
	if err != nil {
		return "", errors.Wrap(err, "invalid provider endpoint")
	}
	if (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return "", errors.New("invalid provider endpoint: use an http or https URL")
	}
	return strings.TrimRight(endpoint, "/"), nil
}

// NewGeminiClient connects to Gemini using the API version from the configured endpoint.
func NewGeminiClient(ctx context.Context, cfg ProviderConfig, client *http.Client) (*genai.Client, error) {
	endpoint, err := providerEndpoint(cfg.Endpoint)
	if err != nil {
		return nil, err
	}
	if cfg.APIKey == "" {
		return nil, errors.New("Gemini API key is required")
	}
	parsed, err := url.Parse(endpoint)
	if err != nil {
		return nil, errors.Wrap(err, "invalid Gemini endpoint")
	}
	version := "v1beta"
	for _, supported := range []string{"v1alpha", "v1beta", "v1"} {
		if prefix, ok := strings.CutSuffix(parsed.Path, "/"+supported); ok {
			parsed.Path = prefix
			version = supported
			break
		}
	}
	options := genai.HTTPOptions{BaseURL: strings.TrimRight(parsed.String(), "/"), APIVersion: version}
	if client != nil && client.Timeout > 0 {
		timeout := client.Timeout
		options.Timeout = &timeout
	}
	return genai.NewClient(ctx, &genai.ClientConfig{
		APIKey:      cfg.APIKey,
		Backend:     genai.BackendGeminiAPI,
		HTTPClient:  client,
		HTTPOptions: options,
	})
}
