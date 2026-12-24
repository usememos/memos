// Package memoembedding keeps an embedding of every memo's text for semantic
// search, and ranks memos by how close they are in meaning to a query.
//
// The memo_embedding table holds one row per memo. A background Runner keeps
// it in step with the memo table: it works out what is missing or stale by
// comparing the two tables, so a crash, a provider outage, a model change or a
// restore from backup needs no repair step. Scoring reads an in-process copy of
// the rows for the current model.
package memoembedding

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"math"
	"strings"
	"unicode/utf8"

	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/provider/ai"
)

// textVersion identifies the rule that turns a memo into the text it is
// indexed by. Bump it when IndexedText changes for existing content: it is part
// of every row's model identity, so the next pass re-indexes every memo once.
const textVersion = 1

// maxTextRunes cuts the indexed text to a length that fits the input limit of
// the supported embedding models in every script. A longer memo is indexed by
// its beginning.
const maxTextRunes = 2000

// MinScore is the least closeness, as a cosine similarity, at which a memo
// counts as related to a query.
//
// It is provisional: closeness scales differ per model, and the value needs
// checking against real memos for each suggested model.
const MinScore = 0.3

// Config is the embedding capability as the instance has it set.
type Config struct {
	Provider ai.ProviderConfig
	// Model is the provider's model identifier.
	Model string
	// Identity is stored with every embedding. Embeddings are compared only
	// with embeddings of the same identity.
	Identity string
}

// ConfigFromSetting returns the embedding capability of an AI setting. It
// reports false when the capability is unset or names a missing provider.
func ConfigFromSetting(setting *storepb.InstanceAISetting) (Config, bool) {
	cfg := setting.GetEmbedding()
	if cfg.GetProviderId() == "" || cfg.GetModel() == "" {
		return Config{}, false
	}
	for _, provider := range setting.GetProviders() {
		if provider.GetId() != cfg.GetProviderId() {
			continue
		}
		resolved := ai.ProviderFromStore(provider)
		return Config{
			Provider: resolved,
			Model:    cfg.GetModel(),
			Identity: fmt.Sprintf("v%d|%s|%s|%s", textVersion, resolved.Type, resolved.Endpoint, cfg.GetModel()),
		}, true
	}
	return Config{}, false
}

// IndexedText returns the text a memo is indexed by: its Markdown content,
// trimmed and cut to maxTextRunes. An empty result means nothing to index.
func IndexedText(content string) string {
	text := strings.TrimSpace(content)
	if utf8.RuneCountInString(text) <= maxTextRunes {
		return text
	}
	runes := []rune(text)
	return strings.TrimSpace(string(runes[:maxTextRunes]))
}

// ContentHash fingerprints indexed text, so text that did not change is not
// sent to the provider again.
func ContentHash(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

// normalize scales a vector to unit length, so closeness is a dot product. A
// zero vector, which cannot be compared, is returned as nil.
func normalize(vector []float32) []float32 {
	var sum float64
	for _, value := range vector {
		sum += float64(value) * float64(value)
	}
	if sum == 0 || math.IsNaN(sum) || math.IsInf(sum, 0) {
		return nil
	}
	norm := math.Sqrt(sum)
	normalized := make([]float32, len(vector))
	for i, value := range vector {
		normalized[i] = float32(float64(value) / norm)
	}
	return normalized
}

// encode stores a vector as little-endian float32 bytes.
func encode(vector []float32) []byte {
	data := make([]byte, 4*len(vector))
	for i, value := range vector {
		binary.LittleEndian.PutUint32(data[4*i:], math.Float32bits(value))
	}
	return data
}

// decode reads a stored vector. It reports false for bytes that are not a
// whole number of float32 values or that hold nothing.
func decode(data []byte) ([]float32, bool) {
	if len(data) == 0 || len(data)%4 != 0 {
		return nil, false
	}
	vector := make([]float32, len(data)/4)
	for i := range vector {
		vector[i] = math.Float32frombits(binary.LittleEndian.Uint32(data[4*i:]))
	}
	return vector, true
}

// dot returns the dot product of two vectors of the same length. Four running
// sums let the CPU work on several products at once.
func dot(a, b []float32) float32 {
	b = b[:len(a)]
	var s0, s1, s2, s3 float32
	i := 0
	for ; i+4 <= len(a); i += 4 {
		s0 += a[i] * b[i]
		s1 += a[i+1] * b[i+1]
		s2 += a[i+2] * b[i+2]
		s3 += a[i+3] * b[i+3]
	}
	for ; i < len(a); i++ {
		s0 += a[i] * b[i]
	}
	return s0 + s1 + s2 + s3
}
