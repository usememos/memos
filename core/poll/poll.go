// Package poll reads the polls of the polls addon from memo content. A poll
// is a fenced code block with the language `poll` whose body is YAML:
//
//	```poll
//	id: 0d1f6c2e-8a1b-4c3d-9e8f-1a2b3c4d5e6f
//	question: Where should we meet?
//	type: single
//	options:
//	  - Office
//	  - Park
//	```
//
// The block is the poll's definition; the store keeps only its votes. The web
// app parses the same block the same way (web/src/lib/poll.ts).
package poll

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"

	"github.com/pkg/errors"
	"gopkg.in/yaml.v3"

	"github.com/usememos/memos/store"
)

// LanguageTag is the info string of a poll block.
const LanguageTag = "poll"

// Choice modes.
const (
	TypeSingle   = "single"
	TypeMultiple = "multiple"
)

// Definition is a poll as written in a memo, normalized.
type Definition struct {
	ID       string
	Question string
	Type     string
	Options  []string
}

type rawDefinition struct {
	ID       string   `yaml:"id"`
	Question string   `yaml:"question"`
	Type     string   `yaml:"type"`
	Options  []string `yaml:"options"`
}

// Find returns the definition of poll id in content, or nil when content has
// no valid poll block with that id. Only the memo's current content counts,
// so a stale or copied id with no block here is not this memo's poll.
func Find(content, id string) *Definition {
	if !store.PollUIDPattern.MatchString(id) {
		return nil
	}
	for _, body := range fencedBlocks(content, LanguageTag) {
		var raw rawDefinition
		if err := yaml.Unmarshal([]byte(body), &raw); err != nil || raw.ID != id {
			continue
		}
		if definition := normalize(&raw); definition != nil {
			return definition
		}
	}
	return nil
}

func normalize(raw *rawDefinition) *Definition {
	if !store.PollUIDPattern.MatchString(raw.ID) || strings.TrimSpace(raw.Question) == "" {
		return nil
	}
	options := make([]string, 0, len(raw.Options))
	for _, option := range raw.Options {
		if option = strings.TrimSpace(option); option != "" {
			options = append(options, option)
		}
	}
	if len(options) < 2 || len(options) > store.MaxPollOptions {
		return nil
	}
	pollType := TypeSingle
	if raw.Type == TypeMultiple {
		pollType = TypeMultiple
	}
	return &Definition{ID: raw.ID, Question: strings.TrimSpace(raw.Question), Type: pollType, Options: options}
}

// Hash identifies what votes depend on: the options, their order and the
// choice mode, but not the question, so fixing a typo in the question keeps
// the votes. It hashes JSON, which escapes every control character, so two
// different option lists never hash alike.
func (d *Definition) Hash() string {
	payload, _ := json.Marshal(struct {
		Type    string   `json:"type"`
		Options []string `json:"options"`
	}{Type: d.Type, Options: d.Options})
	sum := sha256.Sum256(payload)
	return hex.EncodeToString(sum[:])
}

// ValidateSelection checks a vote's option indexes against the definition.
func (d *Definition) ValidateSelection(optionIndexes []int32) error {
	seen := map[int32]bool{}
	for _, index := range optionIndexes {
		if index < 0 || int(index) >= len(d.Options) {
			return errors.Errorf("option index %d is out of range", index)
		}
		seen[index] = true
	}
	if d.Type == TypeSingle && len(seen) > 1 {
		return errors.New("a single-choice poll takes one option")
	}
	return nil
}

// fencedBlocks returns the body of every fenced code block in content whose
// info string is lang: a fence of three or more backticks or tildes, closed
// by a line of at least as many of the same character, or by the end.
func fencedBlocks(content, lang string) []string {
	lines := strings.Split(content, "\n")
	var blocks []string
	for i := 0; i < len(lines); i++ {
		trimmed := strings.TrimLeft(lines[i], " \t")
		marker := fenceRun(trimmed)
		if marker == "" {
			continue
		}
		info := strings.TrimSpace(trimmed[len(marker):])
		end := i + 1
		for end < len(lines) {
			closing := strings.TrimSpace(lines[end])
			if run := fenceRun(closing); run != "" && run[0] == marker[0] && len(run) >= len(marker) && run == closing {
				break
			}
			end++
		}
		if strings.EqualFold(info, lang) {
			blocks = append(blocks, strings.Join(lines[i+1:min(end, len(lines))], "\n"))
		}
		i = end
	}
	return blocks
}

func fenceRun(line string) string {
	if len(line) < 3 || (line[0] != '`' && line[0] != '~') {
		return ""
	}
	n := 0
	for n < len(line) && line[n] == line[0] {
		n++
	}
	if n < 3 {
		return ""
	}
	return line[:n]
}
