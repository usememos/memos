package linkmeta

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/pkg/errors"
)

const scrapeURL = "https://api.context.dev/v1/web/scrape"
const excerptLimit = 1 << 20

var (
	publicPage   = regexp.MustCompile(`^https://(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}/[a-zA-Z0-9_./~-]*$`)
	plainLead    = regexp.MustCompile(`^[\pL\pN .,:;!?'-]{40,300}$`)
	errNoExcerpt = errors.New("no usable excerpt")
)

// Excerpts restricts paid lookups to public URLs reviewed by the operator.
type Excerpts struct {
	key    string
	pages  map[string]bool
	client *http.Client
}

// NewExcerpts accepts one exact HTTPS page per line. Omit the key to disable.
func NewExcerpts(key, pages string) *Excerpts {
	client := newHTTPClient()
	client.Timeout = 20 * time.Second
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	e := &Excerpts{key: strings.TrimSpace(key), pages: make(map[string]bool), client: client}
	for line := range strings.Lines(pages) {
		page := strings.TrimSpace(line)
		if len(page) <= 2048 && publicPage.MatchString(page) && !strings.Contains(page, "/..") && !strings.Contains(page, "/./") && !strings.HasSuffix(page, "/.") {
			e.pages[page] = true
		}
	}
	return e
}

// Allows checks policy locally without doing DNS or network I/O.
func (e *Excerpts) Allows(page string) bool {
	return e != nil && e.key != "" && e.pages[page]
}

// Suggest returns a plain-text lead for review. The caller must first verify
// ownership, consent, the outbound budget and absence of a native description.
func (e *Excerpts) Suggest(ctx context.Context, page string) (string, error) {
	if !e.Allows(page) {
		return "", errNoExcerpt
	}
	target, err := url.Parse(page)
	if err != nil || validateURL(page) != nil {
		return "", errNoExcerpt
	}
	ctx, cancel := context.WithTimeout(ctx, e.client.Timeout)
	defer cancel()
	if _, err := resolveAllowedIPs(ctx, target.Hostname()); err != nil {
		return "", errNoExcerpt
	}
	body, err := json.Marshal(map[string]any{"url": page, "formats": map[string]bool{"markdown": true}})
	if err != nil {
		return "", errNoExcerpt
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, scrapeURL, bytes.NewReader(body))
	if err != nil {
		return "", errNoExcerpt
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+e.key)
	res, err := e.client.Do(req)
	if err != nil {
		return "", errNoExcerpt
	}
	defer res.Body.Close()
	mediaType, err := getMediatype(res)
	if res.StatusCode != http.StatusOK || err != nil || mediaType != "application/json" {
		return "", errNoExcerpt
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, excerptLimit+1))
	if err != nil || len(raw) > excerptLimit || !utf8.Valid(raw) {
		return "", errNoExcerpt
	}
	var result struct {
		URL       string          `json:"url"`
		Error     json.RawMessage `json:"error"`
		Partial   bool            `json:"isPartial"`
		Truncated bool            `json:"isTruncated"`
		Markdown  struct {
			Requested bool   `json:"requested"`
			Success   bool   `json:"success"`
			Truncated bool   `json:"isTruncated"`
			Data      string `json:"data"`
		} `json:"markdown"`
	}
	if json.Unmarshal(raw, &result) != nil || result.URL != page || result.Partial || result.Truncated || (len(result.Error) > 0 && string(result.Error) != "null") {
		return "", errNoExcerpt
	}
	md := result.Markdown
	if !md.Requested || !md.Success || md.Truncated || strings.Contains(md.Data, e.key) {
		return "", errNoExcerpt
	}
	heading, rest, ok := strings.Cut(md.Data, "\n\n")
	if !ok || !strings.HasPrefix(heading, "# ") || strings.Contains(heading, "\n") {
		return "", errNoExcerpt
	}
	lead, _, _ := strings.Cut(rest, "\n\n")
	lead = strings.Trim(lead, " ")
	if !plainLead.MatchString(lead) {
		return "", errNoExcerpt
	}
	return lead, nil
}
