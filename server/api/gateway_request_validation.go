package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	apipb "github.com/usememos/memos/proto/gen/api"
)

const createMemoProcedure = "/memos.api.MemoService/CreateMemo"

// validateCreateMemoBody enforces the Memo schema on the REST CreateMemo body
// before the gateway decodes it. The gateway unmarshaler discards unknown
// fields, so without this check an unknown visibility string silently becomes
// VISIBILITY_UNSPECIFIED (saved as PRIVATE) and a missing content field becomes
// an empty memo, while the OpenAPI document and the MCP tool reject both.
func validateCreateMemoBody(r *http.Request) error {
	body, err := io.ReadAll(r.Body)
	if err != nil {
		return status.Errorf(codes.InvalidArgument, "failed to read request body: %v", err)
	}
	// Restore the body for the gateway handler.
	r.Body = io.NopCloser(bytes.NewReader(body))

	var raw map[string]json.RawMessage
	decoder := json.NewDecoder(bytes.NewReader(body))
	if err := decoder.Decode(&raw); err != nil {
		return nil //nolint:nilerr // Let the gateway report malformed JSON in its usual error shape.
	}
	if err := decoder.Decode(&struct{}{}); err != io.EOF {
		return status.Errorf(codes.InvalidArgument, "unexpected data after the JSON object")
	}
	for key := range raw {
		if key != "visibility" && strings.EqualFold(key, "visibility") {
			return status.Errorf(codes.InvalidArgument, "memo field %q must be spelled \"visibility\"", key)
		}
	}
	content, ok := raw["content"]
	if !ok || isJSONNull(content) {
		return status.Errorf(codes.InvalidArgument, "memo content is required")
	}
	var contentValue string
	if err := json.Unmarshal(content, &contentValue); err != nil {
		return status.Errorf(codes.InvalidArgument, "memo content must be a string")
	}
	if visibility, ok := raw["visibility"]; ok && !isJSONNull(visibility) {
		var value string
		if err := json.Unmarshal(visibility, &value); err == nil {
			if _, ok := apipb.Visibility_value[value]; !ok {
				return status.Errorf(codes.InvalidArgument, "invalid memo visibility %q", value)
			}
		}
		// Numeric enum values are validated by the service after decoding.
	}
	return nil
}

func isJSONNull(raw json.RawMessage) bool {
	return bytes.Equal(bytes.TrimSpace(raw), []byte("null"))
}
