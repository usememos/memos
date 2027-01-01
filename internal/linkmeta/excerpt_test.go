package linkmeta

import (
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestExcerpts(t *testing.T) {
	const page = "https://info.cern.ch/hypertext/WWW/History.html"
	const lead = "A few steps to date in the WWW project history are as follows:"
	const good = `{"url":"` + page + `","markdown":{"requested":true,"success":true,"data":"# History\n\n` + lead + `\n\nMarch 1989"}}`
	require.False(t, NewExcerpts("", page).Allows(page))
	for _, bad := range []string{
		page + "/.", page + "?token=x", page + "#x", "https://u:p@example.com/x",
		"https://localhost/", "https://127.0.0.1/", "http://example.org/",
		"https://example.org/%61", "https://example.org:443/",
	} {
		require.False(t, NewExcerpts("fake", bad).Allows(bad))
	}
	e := NewExcerpts("fixture-key", page)
	old := lookupIPAddr
	t.Cleanup(func() { lookupIPAddr = old })
	ip := "192.168.0.1"
	lookupIPAddr = func(context.Context, string) ([]net.IPAddr, error) { return []net.IPAddr{{IP: net.ParseIP(ip)}}, nil }
	count := 0
	body := good
	contentType := "application/json; charset=utf-8"
	code := 200
	e.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		count++
		require.Equal(t, scrapeURL, r.URL.String())
		require.Equal(t, "POST", r.Method)
		require.Equal(t, "Bearer fixture-key", r.Header.Get("Authorization"))
		b, err := io.ReadAll(r.Body)
		require.NoError(t, err)
		require.JSONEq(t, `{"url":"`+page+`","formats":{"markdown":true}}`, string(b))
		res := response(r, code, contentType, body)
		res.Header.Set("Location", "https://bad.example.org/")
		return res, nil
	})
	_, err := e.Suggest(t.Context(), page)
	require.Error(t, err)
	_, err = e.Suggest(t.Context(), page+"x")
	require.Error(t, err)
	require.Zero(t, count)
	ip = "93.184.216.34"
	got, err := e.Suggest(t.Context(), page)
	require.NoError(t, err)
	require.Equal(t, lead, got)
	code = 302
	_, err = e.Suggest(t.Context(), page)
	require.Error(t, err)
	require.Equal(t, 2, count)
	code = 200
	contentType = "text/html"
	_, err = e.Suggest(t.Context(), page)
	require.ErrorIs(t, err, errNoExcerpt)
	contentType = "application/json"
	for _, body = range []string{
		"{", strings.Repeat(" ", excerptLimit) + good,
		strings.Replace(good, page, page+"x", 1),
		strings.Replace(good, "{", `{"isPartial":true,`, 1),
		strings.Replace(good, "true", "false", 1),
		strings.Replace(good, lead, lead+"<b>", 1),
		strings.Replace(good, lead, lead+"fixture-key", 1),
		strings.Replace(good, lead, lead+"\u202e", 1),
		strings.Replace(good, lead, "short", 1),
		strings.Replace(good, lead, strings.Repeat("A", 301), 1),
		strings.Replace(good, lead, lead+"[link](example.org)", 1),
		strings.Replace(good, `"requested":true`, `"requested":true,"isTruncated":true`, 1),
	} {
		text, err := e.Suggest(t.Context(), page)
		require.ErrorIs(t, err, errNoExcerpt)
		require.Empty(t, text)
	}
}

// These fixtures retain the two different paragraph structures without
// recording a public page or contacting a remote host.
func TestExcerptNativeBaseline(t *testing.T) {
	const root = "https://info.cern.ch/hypertext/WWW/"
	const lead = "A sufficiently long paragraph should be preserved by the native parser."
	for _, tc := range []struct{ page, markup, description string }{
		{"History.html", "<title>History</title><h1>History</h1>" + lead + "<dl><dt>Date</dt><dd>Entry</dd></dl>", ""},
		{"TheProject.html", "<title>Project</title><p>" + lead + "</p>", lead},
	} {
		t.Run(tc.page, func(t *testing.T) {
			f := newTestFetcher(roundTripFunc(func(r *http.Request) (*http.Response, error) { return htmlResponse(r, tc.markup), nil }))
			metadata, err := f.Get(t.Context(), root+tc.page)
			require.NoError(t, err)
			require.NotEmpty(t, metadata.Title)
			require.Equal(t, tc.description, metadata.Description)
		})
	}
}
