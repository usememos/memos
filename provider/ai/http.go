package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"math"
	"math/rand/v2"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/pkg/errors"
)

// wireString accepts scalar identifiers and codes. Some compatible services
// encode model IDs and error codes as JSON numbers instead of strings.
type wireString string

func (s *wireString) UnmarshalJSON(data []byte) error {
	switch data[0] {
	case '"':
		return json.Unmarshal(data, (*string)(s))
	case 'n', '{', '[':
		*s = ""
	default:
		*s = wireString(data)
	}
	return nil
}

func postJSON(ctx context.Context, client *http.Client, cfg ProviderConfig, path string, params, result any) error {
	body, err := json.Marshal(params)
	if err != nil {
		return err
	}
	return request(ctx, client, cfg, path, "application/json", body, result)
}

// PostAudio sends a prepared multipart recording to a transcription endpoint.
func PostAudio(ctx context.Context, client *http.Client, cfg ProviderConfig, path, contentType string, body []byte, result any) error {
	return request(ctx, client, cfg, path, contentType, body, result)
}

// request reads a JSON response. Model listings have no request body. The
// other calls encode once so a retry can replay even a non-seekable upload.
func request(ctx context.Context, client *http.Client, cfg ProviderConfig, path, contentType string, body []byte, result any) error {
	endpoint, err := providerEndpoint(cfg.Endpoint)
	if err != nil {
		return err
	}
	spec, _ := LookupSpec(cfg.Type)
	method := http.MethodGet
	if body != nil {
		method = http.MethodPost
	}
	for attempt := 0; ; attempt++ {
		req, err := http.NewRequestWithContext(ctx, method, endpoint+"/"+path, bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Accept", "application/json")
		if contentType != "" {
			req.Header.Set("Content-Type", contentType)
		}
		if cfg.APIKey != "" {
			req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
		}
		if spec.Protocol == ProtocolAnthropic {
			req.Header.Set("anthropic-version", "2026-10-21")
			// Some Messages-compatible services only read x-api-key.
			if cfg.APIKey != "" {
				req.Header.Set("x-api-key", cfg.APIKey)
			}
		}

		resp, err := client.Do(req)
		canRetry := attempt < 2 && !singleAttempt(ctx) && ctx.Err() == nil
		var delay time.Duration
		var directed bool
		if canRetry && resp != nil {
			delay, directed = retryAfter(resp.Header)
			// OpenAI gives up rather than retrying earlier than requested.
			if delay == math.MaxInt64 || (spec.Protocol != ProtocolAnthropic && delay > 2*time.Minute) {
				canRetry = false
			}
		}
		switch {
		case err != nil:
			// A non-nil response with an error means CheckRedirect refused it.
			if !canRetry || resp != nil || errors.Is(err, ErrRedirected) {
				return err
			}
		case canRetry && retryStatus(resp):
			resp.Body.Close()
		default:
			data, readErr := io.ReadAll(resp.Body)
			resp.Body.Close()
			if readErr == nil {
				return decodeResponse(resp, spec.Protocol, data, result)
			}
			// Only Anthropic retries a connection dropped during the body.
			if !canRetry || spec.Protocol != ProtocolAnthropic || resp.Header.Get("x-should-retry") == "false" {
				return readErr
			}
		}
		if !directed {
			delay = 500 * time.Millisecond << attempt
			delay -= rand.N(delay / 4)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(delay):
		}
	}
}

func decodeResponse(resp *http.Response, protocol Protocol, data []byte, result any) error {
	if resp.StatusCode >= http.StatusBadRequest {
		return responseFailure(resp, protocol, data)
	}
	mediaType, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if !strings.Contains(mediaType, "application/json") && !strings.HasSuffix(mediaType, "+json") {
		return errors.New("expected a JSON provider response")
	}
	return json.NewDecoder(bytes.NewReader(data)).Decode(result)
}

func retryStatus(resp *http.Response) bool {
	switch resp.Header.Get("x-should-retry") {
	case "true":
		return true
	case "false":
		return false
	}
	switch resp.StatusCode {
	case http.StatusRequestTimeout, http.StatusConflict, http.StatusTooManyRequests:
		return true
	}
	return resp.StatusCode >= http.StatusInternalServerError
}

// retryAfter prefers milliseconds, then seconds or an HTTP date.
func retryAfter(header http.Header) (time.Duration, bool) {
	if delay, ok := retryDuration(header.Get("Retry-After-Ms"), time.Millisecond); ok {
		return delay, true
	}
	value := header.Get("Retry-After")
	if value == "" {
		return 0, false
	}
	if delay, ok := retryDuration(value, time.Second); ok {
		return delay, true
	}
	if at, err := http.ParseTime(value); err == nil {
		return max(0, time.Until(at)), true
	}
	return 0, false
}

func retryDuration(value string, unit time.Duration) (time.Duration, bool) {
	if value == "" {
		return 0, false
	}
	n, err := strconv.ParseFloat(value, 64)
	// An overflowing delay must not wrap into an immediate retry.
	if errors.Is(err, strconv.ErrRange) && n > 0 {
		return math.MaxInt64, true
	}
	if err != nil || n < 0 || math.IsNaN(n) || math.IsInf(n, 0) {
		return 0, false
	}
	if n >= float64(math.MaxInt64)/float64(unit) {
		return math.MaxInt64, true
	}
	return time.Duration(n * float64(unit)), true
}
