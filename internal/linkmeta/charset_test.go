package linkmeta

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestHTMLMetaFetcherDecodesDeclaredCharset(t *testing.T) {
	tests := []struct {
		name        string
		contentType string
		body        string
		wantTitle   string
	}{
		{
			name:        "charset from the Content-Type header",
			contentType: "text/html; charset=iso-8859-1",
			body: `<html><head><title>Caf` + "\xe9" + ` r` + "\xe9" + `sum` + "\xe9" + `</title>` +
				`<meta property="og:image" content="/cover.png"></head><body></body></html>`,
			wantTitle: "Caf\u00e9 r\u00e9sum\u00e9",
		},
		{
			name:        "charset from the document's own meta tag",
			contentType: "text/html",
			body: `<html><head><meta charset="windows-1252">` +
				`<title>Na` + "\xef" + `ve d` + "\xe9" + `j` + "\xe0" + ` vu</title></head><body></body></html>`,
			wantTitle: "Na\u00efve d\u00e9j\u00e0 vu",
		},
		{
			name:        "a meta declaration takes precedence over valid UTF-8 bytes",
			contentType: "text/html",
			body:        `<html><head><meta charset="windows-1252"><title>` + "\xc2\xa3" + `</title></head></html>`,
			wantTitle:   "\u00c2\u00a3",
		},
		{
			name:        "a UTF-8 page that declares nothing",
			contentType: "text/html",
			body:        `<html><head><title>Caf` + "\u00e9" + `</title></head><body></body></html>`,
			wantTitle:   "Caf\u00e9",
		},
		{
			name:        "a UTF-8 page whose first kilobyte is ASCII",
			contentType: "text/html",
			body: `<html><head><!--` + strings.Repeat("a", 1100) + `--><title>Caf` + "\u00e9" +
				`</title></head><body></body></html>`,
			wantTitle: "Caf\u00e9",
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
				return response(req, http.StatusOK, test.contentType, test.body), nil
			}))

			meta, err := fetcher.Get(context.Background(), "http://93.184.216.34/page")
			require.NoError(t, err)
			require.Equal(t, test.wantTitle, meta.Title)
		})
	}
}

func TestHTMLMetaFetcherPreservesUTF8AtReadLimit(t *testing.T) {
	head := `<html><head><!--` + strings.Repeat("a", 1100) + `--><title>Caf` + "\u00e9" +
		`</title><meta property="og:image" content="/cover.png"></head><body>`
	body := head + strings.Repeat("a", initialHTMLMetaBytes-len(head)-1) + "\u00e9</body></html>"
	fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return response(req, http.StatusOK, "text/html", body), nil
	}))

	meta, err := fetcher.Get(context.Background(), "http://93.184.216.34/page")
	require.NoError(t, err)
	require.Equal(t, "Caf\u00e9", meta.Title)
}

func TestHTMLMetaFetcherHandlesEmptyBody(t *testing.T) {
	fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return response(req, http.StatusOK, "text/html; charset=iso-8859-1", ""), nil
	}))

	meta, err := fetcher.Get(context.Background(), "http://93.184.216.34/page")
	require.NoError(t, err)
	require.Empty(t, meta.Title)
}
