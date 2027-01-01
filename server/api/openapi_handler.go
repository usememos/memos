package api

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"time"

	"github.com/pkg/errors"
	"gopkg.in/yaml.v3"

	"github.com/usememos/memos/internal/httphandler"
	memosproto "github.com/usememos/memos/proto"
)

// openAPIPath is where an instance serves the contract of its own REST API.
const openAPIPath = "/api/openapi.json"

const openAPIDescription = "The REST API of the running build. It describes which operations, parameters and data structures the build " +
	"provides; instance settings and permissions still decide what a caller may use. File downloads, memo export and the live " +
	"update stream are not included. Breaking changes are recorded in " +
	"https://github.com/usememos/memos/blob/main/proto/api/CHANGELOG.md."

// newOpenAPIHandler serves the embedded OpenAPI document as JSON, so clients can
// check the running build for what they depend on instead of its version number.
// The document is the same for every caller and holds no instance data, so it
// needs no authentication, even on a private instance.
func newOpenAPIHandler(version string) (http.Handler, error) {
	document := map[string]any{}
	if err := yaml.Unmarshal(memosproto.OpenAPIYAML(), &document); err != nil {
		return nil, errors.Wrap(err, "failed to parse embedded OpenAPI document")
	}
	// The generator leaves the title empty and the version at a placeholder.
	document["info"] = map[string]any{
		"title":       "Memos API",
		"description": openAPIDescription,
		"version":     version,
	}
	body, err := json.Marshal(document)
	if err != nil {
		return nil, errors.Wrap(err, "failed to encode OpenAPI document")
	}
	digest := sha256.Sum256(body)
	etag := `"` + hex.EncodeToString(digest[:16]) + `"`

	return httphandler.Func(func(w http.ResponseWriter, r *http.Request) error {
		header := w.Header()
		header.Set("Content-Type", "application/json")
		// Caches may keep the document but must revalidate it, so an upgrade is
		// seen at once and an unchanged document costs only a 304.
		header.Set("Cache-Control", "no-cache")
		header.Set("ETag", etag)
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(body))
		return nil
	}), nil
}
