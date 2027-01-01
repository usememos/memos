package linkmeta

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/net/html"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestExtractDocumentMetadataPrecedenceAndFallbacks(t *testing.T) {
	tests := []struct {
		name     string
		markup   string
		expected HTMLMeta
	}{
		{
			name: "Open Graph wins field by field",
			markup: `<html><head>
				<title>Standard title</title>
				<meta name="description" content="Standard description">
				<meta property="og:title" content="Open Graph title">
				<meta name="twitter:title" content="Twitter title">
				<meta name="twitter:description" content="Twitter description">
				<meta name="twitter:image" content="/twitter.png">
			</head></html>`,
			expected: HTMLMeta{
				Title:       "Open Graph title",
				Description: "Twitter description",
				Image:       "https://example.com/twitter.png",
			},
		},
		{
			name: "JSON-LD text with HTML entities",
			markup: `<html><head><script type="application/ld+json">{
				"@type":"Article",
				"headline":"Rock &amp; Roll isn&#8217;t dead",
				"description":"Q&#038;A with the band, AT&T &copywriting;"
			}</script></head></html>`,
			expected: HTMLMeta{
				Title:       "Rock & Roll isn’t dead",
				Description: "Q&A with the band, AT&T &copywriting;",
			},
		},
		{
			name: "JSON-LD graph and image object",
			markup: `<html><head><script type="application/ld+json">{
				"@graph": [
					{"@type":"Organization","name":"Publisher"},
					{"@type":"NewsArticle","headline":"JSON-LD title","description":"JSON-LD description","image":{"contentUrl":"images/cover.jpg"}}
				]
			}</script></head></html>`,
			expected: HTMLMeta{
				Title:       "JSON-LD title",
				Description: "JSON-LD description",
				Image:       "https://example.com/posts/images/cover.jpg",
			},
		},
		{
			name: "nested JSON-LD main entity",
			markup: `<html><head><script type="application/ld+json">{
				"@type":"WebPage",
				"mainEntity":{
					"@type":"Article",
					"headline":"Nested article title",
					"description":"Nested article description",
					"image":"/nested.png"
				}
			}</script></head></html>`,
			expected: HTMLMeta{
				Title:       "Nested article title",
				Description: "Nested article description",
				Image:       "https://example.com/nested.png",
			},
		},
		{
			name: "JSON-LD breadcrumb trail",
			markup: `<html><head><title>Page title</title><script type="application/ld+json">{
				"@type":"BreadcrumbList",
				"itemListElement":[
					{"@type":"ListItem","position":1,"name":"Home","item":"https://example.com/"},
					{"@type":"ListItem","position":2,"name":"Posts","item":"https://example.com/posts"}
				]
			}</script></head></html>`,
			expected: HTMLMeta{Title: "Page title"},
		},
		{
			name: "JSON-LD breadcrumb trail with full type URLs",
			markup: `<html><head><title>Page title</title><script type="application/ld+json">{
				"@type":"https://schema.org/BreadcrumbList",
				"itemListElement":[{"@type":"https://schema.org/ListItem","position":1,"name":"Home","item":"https://example.com/"}]
			}</script></head></html>`,
			expected: HTMLMeta{Title: "Page title"},
		},
		{
			name: "JSON-LD item list",
			markup: `<html><head><title>All products</title><script type="application/ld+json">{
				"@type":"ItemList",
				"itemListElement":[
					{"@type":"ListItem","position":1,"item":{"@type":"Product","name":"First product","description":"First description"}}
				]
			}</script></head></html>`,
			expected: HTMLMeta{Title: "All products"},
		},
		{
			name: "JSON-LD page that is also a list",
			markup: `<html><head><title>Page title</title><script type="application/ld+json">{
				"@type":["WebPage","https://schema.org/ItemList"],
				"name":"List page",
				"description":"List description",
				"itemListElement":[{"@type":"ListItem","item":{"@type":"Product","name":"First product","description":"First description"}}]
			}</script></head></html>`,
			expected: HTMLMeta{Title: "List page", Description: "List description"},
		},
		{
			name: "JSON-LD page of an item list",
			markup: `<html><head><title>Page title</title><script type="application/ld+json">{
				"@type":"ItemList",
				"name":"List name",
				"mainEntityOfPage":{"@type":"https://schema.org/WebPage","name":"List page","description":"List description"},
				"itemListElement":[{"@type":"ListItem","item":{"@type":"Product","name":"First product","description":"First description"}}]
			}</script></head></html>`,
			expected: HTMLMeta{Title: "List page", Description: "List description"},
		},
		{
			name: "JSON-LD list type of another vocabulary",
			markup: `<html><head><title>Page title</title><script type="application/ld+json">{
				"@type":["Article","https://example.org/ItemList"],
				"headline":"Article title",
				"description":"Article description"
			}</script></head></html>`,
			expected: HTMLMeta{Title: "Article title", Description: "Article description"},
		},
		{
			name: "JSON-LD publisher does not replace the page title",
			markup: `<html><head><title>Pricing plans</title><script type="application/ld+json">{
				"@type":"Organization",
				"name":"Acme Inc",
				"logo":"/logo.png"
			}</script></head></html>`,
			expected: HTMLMeta{Title: "Pricing plans"},
		},
		{
			name: "JSON-LD page without a name",
			markup: `<html><head><title>Pricing plans</title><script type="application/ld+json">{
				"@type":"WebPage",
				"author":{"@type":"Person","name":"Jane"},
				"publisher":{"@type":"Organization","name":"Acme Inc"}
			}</script></head></html>`,
			expected: HTMLMeta{Title: "Pricing plans"},
		},
		{
			name: "JSON-LD of another type as a last resort",
			markup: `<html><head><script type="application/ld+json">{
				"@type":"JobPosting",
				"name":"Gardener",
				"description":"Job description"
			}</script></head></html>`,
			expected: HTMLMeta{Title: "Gardener", Description: "Job description"},
		},
		{
			name: "standard metadata",
			markup: `<html><head><title>Standard title</title>
				<meta NAME="Description" content="Standard description">
				<link rel="IMAGE_SRC" href="/standard.png">
			</head></html>`,
			expected: HTMLMeta{
				Title:       "Standard title",
				Description: "Standard description",
				Image:       "https://example.com/standard.png",
			},
		},
		{
			name: "semantic main content",
			markup: `<html><body><nav><h1>Navigation title</h1></nav><main>
				<h1>Semantic title</h1>
				<p>This paragraph is deliberately long enough to become the semantic preview description.</p>
				<img src="./semantic.png">
			</main></body></html>`,
			expected: HTMLMeta{
				Title:       "Semantic title",
				Description: "This paragraph is deliberately long enough to become the semantic preview description.",
				Image:       "https://example.com/posts/semantic.png",
			},
		},
		{
			name: "semantic image after icons and tracking pixels",
			markup: `<html><body><main>
				<h1>Article</h1>
				<img src="/pixel.gif" width="1" height="1">
				<img src="/notice.png" width="50" height="39">
				<img src="/badge.png" height="20px">
				<img src="/photo.png" width="80" height="49">
			</main></body></html>`,
			expected: HTMLMeta{
				Title: "Article",
				Image: "https://example.com/photo.png",
			},
		},
		{
			name: "semantic image with a relative width",
			markup: `<html><body><main>
				<h1>Article</h1>
				<img src="/photo.png" width="40%" height="auto">
			</main></body></html>`,
			expected: HTMLMeta{
				Title: "Article",
				Image: "https://example.com/photo.png",
			},
		},
		{
			name:     "semantic content with only icons",
			markup:   `<html><body><main><h1>Article</h1><img src="/icon.svg" width="18" height="18"></main></body></html>`,
			expected: HTMLMeta{Title: "Article"},
		},
		{
			name: "line breaks in semantic content",
			markup: `<html><body>
				<h1>Opening<br>hours</h1>
				<p>The museum opens at nine every morning<br/>and closes at five.</p>
			</body></html>`,
			expected: HTMLMeta{
				Title:       "Opening hours",
				Description: "The museum opens at nine every morning and closes at five.",
			},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			meta := extractTestMetadata(t, test.markup)
			require.Equal(t, test.expected, *meta)
		})
	}
}

func TestExtractDocumentMetadataSkipsUnrenderedText(t *testing.T) {
	const expected = "Dhaka (pronounced [ˈɖʱaka]) is the capital and largest city of Bangladesh."
	tests := []struct {
		name    string
		element string
	}{
		{name: "style", element: `<style>.mw-parser-output .IPA-label-small{font-size:85%}</style>`},
		{name: "script", element: `<script>window.ads = [];</script>`},
		{name: "noscript", element: `<noscript><img src="/lazy.png"></noscript>`},
		{name: "SVG labels", element: `<svg><title>Listen</title><desc>A speaker</desc><path d="M0 0"/></svg>`},
		{name: "nested SVG label markup", element: `<svg><title><span>Listen</span></title><desc><b>A speaker</b></desc><path d="M0 0"/></svg>`},
		{name: "SVG label line break", element: `<svg><title><br></title></svg>`},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			document, err := html.Parse(strings.NewReader(`<body><h1>Dhaka` + test.element + `</h1>
				<p>Dhaka (<span>` + test.element + `pronounced [ˈɖʱaka]</span>) is the capital and largest city of Bangladesh.</p></body>`))
			require.NoError(t, err)

			sources, _ := extractDocumentMetadata(document)
			assert.Equal(t, "Dhaka", sources.semantic.title)
			assert.Equal(t, expected, sources.semantic.description)
		})
	}
}

func TestExtractDocumentMetadataSkipsUnrenderedSemanticBlocks(t *testing.T) {
	const markup = `<html><body><main>
		<svg><desc><h1>Chart heading</h1><p>This chart accessibility description is long enough to become a preview.</p><img src="/fallback.png"></desc></svg>
		<h1>Release notes</h1>
		<p>This release improves link preview extraction for modern web pages.</p>
		<img src="/cover.png">
	</main></body></html>`

	meta := extractTestMetadata(t, markup)
	require.Equal(t, HTMLMeta{
		Title:       "Release notes",
		Description: "This release improves link preview extraction for modern web pages.",
		Image:       "https://example.com/cover.png",
	}, *meta)
}

func TestExtractJSONLDImageForms(t *testing.T) {
	tests := []struct {
		name  string
		image string
		want  string
	}{
		{name: "string", image: `"/one.png"`, want: "https://example.com/one.png"},
		{name: "array", image: `["data:image/png;base64,abc", "/two.png"]`, want: "https://example.com/two.png"},
		{name: "url object", image: `{"url":"/three.png"}`, want: "https://example.com/three.png"},
		{name: "content URL object", image: `{"url":"javascript:alert(1)","contentUrl":"/four.png"}`, want: "https://example.com/four.png"},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			markup := `<script type="application/ld+json">{"@type":"Article","headline":"Title","image":` + test.image + `}</script>`
			meta := extractTestMetadata(t, markup)
			require.Equal(t, test.want, meta.Image)
		})
	}
}

func TestExtractDocumentMetadataNormalizesAndTruncatesText(t *testing.T) {
	markup := `<html><head><meta property="og:title" content="  ` + strings.Repeat("A", maxTitleRunes+25) + `&#10;   title  ">
		<meta property="og:description" content="` + strings.Repeat("界", maxDescriptionRunes+25) + `"></head></html>`
	meta := extractTestMetadata(t, markup)

	require.Len(t, []rune(meta.Title), maxTitleRunes)
	require.NotContains(t, meta.Title, "  ")
	require.True(t, strings.HasSuffix(meta.Title, "…"))
	require.Len(t, []rune(meta.Description), maxDescriptionRunes)
	require.True(t, strings.HasSuffix(meta.Description, "…"))
}

func TestExtractDocumentMetadataSkipsUnsafeImages(t *testing.T) {
	markup := `<html><head>
		<meta property="og:image" content="javascript:alert(1)">
		<meta property="og:image" content="/safe.png">
	</head></html>`
	meta := extractTestMetadata(t, markup)
	require.Equal(t, "https://example.com/safe.png", meta.Image)
}

func TestHTMLMetaFetcherOEmbed(t *testing.T) {
	var requests atomic.Int32
	fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		requests.Add(1)
		switch req.URL.Path {
		case "/post":
			return htmlResponse(req, `<html><head>
				<link rel="alternate" type="Application/JSON+OEMBED; charset=utf-8" href="/oembed">
				<meta property="og:title" content="Open Graph title">
				<meta property="og:description" content="Open Graph description">
				<meta property="og:image" content="/og.png">
			</head></html>`), nil
		case "/oembed":
			assert.Contains(t, req.Header.Get("Accept"), "application/json+oembed")
			return response(req, http.StatusOK, "application/json+oembed", `{
				"type":"rich","title":"oEmbed title","description":"oEmbed description",
				"thumbnail_url":"/oembed.png","html":"<script>must not be returned</script>"
			}`), nil
		default:
			return nil, errors.New("unexpected request path: " + req.URL.Path)
		}
	}))

	meta, err := fetcher.Get(context.Background(), "http://93.184.216.34/post")
	require.NoError(t, err)
	require.Equal(t, &HTMLMeta{
		Title:       "oEmbed title",
		Description: "oEmbed description",
		Image:       "http://93.184.216.34/oembed.png",
	}, meta)
	require.EqualValues(t, 2, requests.Load())
}

func TestHTMLMetaFetcherDecodesOEmbedTitle(t *testing.T) {
	fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == "/oembed" {
			return response(req, http.StatusOK, "application/json", `{"type":"rich","title":"Q&#038;A: what&#8217;s new &amp; next, AT&T, art &copywriting &copywriting;"}`), nil
		}
		return htmlResponse(req, `<html><head><link rel="alternate" type="application/json+oembed" href="/oembed"></head></html>`), nil
	}))

	meta, err := fetcher.Get(context.Background(), "http://93.184.216.34/post")
	require.NoError(t, err)
	require.Equal(t, "Q&A: what’s new & next, AT&T, art &copywriting &copywriting;", meta.Title)
}

func TestHTMLMetaFetcherIgnoresInvalidOEmbed(t *testing.T) {
	tests := []struct {
		name        string
		endpoint    string
		contentType string
		body        string
		wantCalls   int32
	}{
		{name: "unsupported content type", endpoint: "/oembed", contentType: "text/html", body: `<p>not JSON</p>`, wantCalls: 2},
		{name: "oversized response", endpoint: "/oembed", contentType: "application/json", body: strings.Repeat("x", maxOEmbedBytes+1), wantCalls: 2},
		{name: "unsafe endpoint", endpoint: "http://127.0.0.1/oembed", contentType: "application/json", body: `{}`, wantCalls: 1},
		{name: "XML discovery", endpoint: "/oembed", contentType: "application/json", body: `{}`, wantCalls: 1},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var calls atomic.Int32
			fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
				call := calls.Add(1)
				if call == 1 {
					discoveryType := "application/json+oembed"
					if test.name == "XML discovery" {
						discoveryType = "text/xml+oembed"
					}
					return htmlResponse(req, `<link rel="alternate" type="`+discoveryType+`" href="`+test.endpoint+`">
						<meta property="og:title" content="Fallback title">`), nil
				}
				return response(req, http.StatusOK, test.contentType, test.body), nil
			}))

			meta, err := fetcher.Get(context.Background(), "http://93.184.216.34/post")
			require.NoError(t, err)
			require.Equal(t, "Fallback title", meta.Title)
			require.Equal(t, test.wantCalls, calls.Load())
		})
	}
}

func TestHTMLMetaFetcherBotAwareSPA(t *testing.T) {
	transport := roundTripFunc(func(req *http.Request) (*http.Response, error) {
		assert.Contains(t, req.Header.Get("Accept"), "text/html")
		if req.Header.Get("User-Agent") == defaultLinkPreviewUserAgent {
			return htmlResponse(req, `<meta property="og:title" content="Rich SPA title">
				<meta property="og:description" content="Prerendered for MemosBot">`), nil
		}
		return htmlResponse(req, `<title>Application shell</title><div id="root"></div>`), nil
	})

	fetcher := newTestFetcher(transport)
	meta, err := fetcher.Get(context.Background(), "http://93.184.216.34/spa")
	require.NoError(t, err)
	require.Equal(t, "Rich SPA title", meta.Title)
	require.Equal(t, "Prerendered for MemosBot", meta.Description)
}

func TestHTMLMetaFetcherDefaultHeadersAndDeadline(t *testing.T) {
	fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		assert.Equal(t, defaultLinkPreviewUserAgent, req.Header.Get("User-Agent"))
		deadline, ok := req.Context().Deadline()
		assert.True(t, ok)
		assert.LessOrEqual(t, time.Until(deadline), fetchTimeout)
		return htmlResponse(req, `<title>Title</title>`), nil
	}))

	_, err := fetcher.Get(context.Background(), "http://93.184.216.34/page")
	require.NoError(t, err)
	require.Equal(t, fetchTimeout, newHTTPClient().Timeout)
}

func TestHTMLMetaFetcherResolvesAgainstFinalResponseURL(t *testing.T) {
	fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		finalRequest := req.Clone(req.Context())
		finalRequest.URL, _ = url.Parse("https://cdn.example.com/final/path/")
		return htmlResponse(finalRequest, `<meta property="og:image" content="cover.png">`), nil
	}))

	meta, err := fetcher.Get(context.Background(), "http://93.184.216.34/original")
	require.NoError(t, err)
	require.Equal(t, "https://cdn.example.com/final/path/cover.png", meta.Image)
}

func TestHTMLMetaFetcherValidatesResponse(t *testing.T) {
	tests := []struct {
		name        string
		status      int
		contentType string
	}{
		{name: "non-2xx", status: http.StatusNotFound, contentType: "text/html"},
		{name: "unsupported content type", status: http.StatusOK, contentType: "application/pdf"},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
				return response(req, test.status, test.contentType, "body"), nil
			}))
			_, err := fetcher.Get(context.Background(), "http://93.184.216.34/page")
			require.Error(t, err)
		})
	}
}

func TestHTMLMetaFetcherAcceptsMalformedContentTypeParameter(t *testing.T) {
	for _, contentType := range []string{"text/html; UTF-8", "text/html;utf-8", "text/html;;charset=utf-8", "text/html; charset="} {
		t.Run(contentType, func(t *testing.T) {
			fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
				return response(req, http.StatusOK, contentType, `<html><head><title>Opening hours</title></head></html>`), nil
			}))

			meta, err := fetcher.Get(context.Background(), "http://93.184.216.34/page")
			require.NoError(t, err)
			require.Equal(t, "Opening hours", meta.Title)
		})
	}
}

func TestHTMLMetaFetcherBoundsHTMLResponse(t *testing.T) {
	body := `<title>Bounded title</title><script>` + strings.Repeat("x", maxHTMLMetaBytes) + `</script><meta property="og:image" content="/outside.png">`
	reader := &countingReadCloser{Reader: strings.NewReader(body)}
	fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		result := response(req, http.StatusOK, "text/html", "")
		result.Body = reader
		return result, nil
	}))

	meta, err := fetcher.Get(context.Background(), "http://93.184.216.34/page")
	require.NoError(t, err)
	require.Equal(t, "Bounded title", meta.Title)
	require.Empty(t, meta.Image)
	require.LessOrEqual(t, reader.bytesRead, int64(maxHTMLMetaBytes))
}

func TestHTMLMetaFetcherStopsAfterInitialLimitWhenMetadataIsComplete(t *testing.T) {
	body := `<meta property="og:title" content="Early title"><meta property="og:image" content="/early.png"><script>` + strings.Repeat("x", maxHTMLMetaBytes)
	reader := &countingReadCloser{Reader: strings.NewReader(body)}
	fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		result := response(req, http.StatusOK, "text/html", "")
		result.Body = reader
		return result, nil
	}))

	meta, err := fetcher.Get(context.Background(), "http://93.184.216.34/page")
	require.NoError(t, err)
	require.Equal(t, "Early title", meta.Title)
	require.Equal(t, "http://93.184.216.34/early.png", meta.Image)
	require.LessOrEqual(t, reader.bytesRead, int64(initialHTMLMetaBytes))
}

func TestHTMLMetaFetcherFindsOEmbedPastInitialLimit(t *testing.T) {
	body := `<html><head><script>` + strings.Repeat("x", initialHTMLMetaBytes) + `</script><link rel="alternate" type="application/json+oembed" href="/oembed"></head></html>`
	var requests atomic.Int32
	fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		requests.Add(1)
		switch req.URL.Path {
		case "/post":
			return htmlResponse(req, body), nil
		case "/oembed":
			return response(req, http.StatusOK, "application/json", `{"title":"Late title","thumbnail_url":"/late.png"}`), nil
		default:
			return nil, errors.New("unexpected request path: " + req.URL.Path)
		}
	}))

	meta, err := fetcher.Get(context.Background(), "http://93.184.216.34/post")
	require.NoError(t, err)
	require.Equal(t, "Late title", meta.Title)
	require.Equal(t, "http://93.184.216.34/late.png", meta.Image)
	require.EqualValues(t, 2, requests.Load())
}

func TestHTMLMetaFetcherReadsPastInitialLimitForPageTitle(t *testing.T) {
	body := `<html><head><script type="application/ld+json">{"@graph":[
		{"@type":"WebPage","image":"/cover.png"},
		{"@type":"Organization","name":"Publisher"}
	]}</script><script>` + strings.Repeat("x", initialHTMLMetaBytes) + `</script><title>Page title</title></head></html>`
	fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return htmlResponse(req, body), nil
	}))

	meta, err := fetcher.Get(context.Background(), "http://93.184.216.34/page")
	require.NoError(t, err)
	require.Equal(t, "Page title", meta.Title)
	require.Equal(t, "http://93.184.216.34/cover.png", meta.Image)
}

func TestHTMLMetaFetcherContextCancellation(t *testing.T) {
	requestStarted := make(chan struct{})
	fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		close(requestStarted)
		<-req.Context().Done()
		return nil, req.Context().Err()
	}))

	ctx, cancel := context.WithCancel(context.Background())
	result := make(chan error, 1)
	go func() {
		_, err := fetcher.Get(ctx, "http://93.184.216.34/page")
		result <- err
	}()
	<-requestStarted
	cancel()
	require.ErrorIs(t, <-result, context.Canceled)
}

func TestHTMLMetaFetcherCache(t *testing.T) {
	var now = time.Date(2026, time.August, 17, 0, 0, 0, 0, time.UTC)
	var successCalls atomic.Int32
	successFetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		successCalls.Add(1)
		return htmlResponse(req, `<title>Cached title</title>`), nil
	}))
	successFetcher.now = func() time.Time { return now }

	first, err := successFetcher.Get(context.Background(), "HTTP://93.184.216.34:80/page#one")
	require.NoError(t, err)
	first.Title = "mutated"
	second, err := successFetcher.Get(context.Background(), "http://93.184.216.34/page#two")
	require.NoError(t, err)
	require.Equal(t, "Cached title", second.Title)
	require.EqualValues(t, 1, successCalls.Load())

	now = now.Add(successCacheTTL + time.Second)
	_, err = successFetcher.Get(context.Background(), "http://93.184.216.34/page")
	require.NoError(t, err)
	require.EqualValues(t, 2, successCalls.Load())

	var failureCalls atomic.Int32
	failureFetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		failureCalls.Add(1)
		return response(req, http.StatusBadGateway, "text/html", "failure"), nil
	}))
	failureFetcher.now = func() time.Time { return now }
	for range 2 {
		_, err := failureFetcher.Get(context.Background(), "http://93.184.216.34/failure")
		require.Error(t, err)
	}
	require.EqualValues(t, 1, failureCalls.Load())
	now = now.Add(failureCacheTTL + time.Second)
	_, err = failureFetcher.Get(context.Background(), "http://93.184.216.34/failure")
	require.Error(t, err)
	require.EqualValues(t, 2, failureCalls.Load())
}

func TestHTMLMetaFetcherBoundsCache(t *testing.T) {
	fetcher := NewHTMLMetaFetcher()
	now := time.Date(2026, time.August, 17, 0, 0, 0, 0, time.UTC)
	fetcher.now = func() time.Time { return now }
	for index := range maxCacheEntries + 1 {
		fetcher.setCached(fmt.Sprintf("https://example.com/%d", index), &HTMLMeta{Title: "title"}, nil, successCacheTTL)
		now = now.Add(time.Second)
	}

	require.Len(t, fetcher.cache, maxCacheEntries)
	_, exists := fetcher.cache["https://example.com/0"]
	require.False(t, exists)
}

func TestHTMLMetaFetcherCoalescesRequests(t *testing.T) {
	var calls atomic.Int32
	started := make(chan struct{})
	release := make(chan struct{})
	fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if calls.Add(1) == 1 {
			close(started)
		}
		<-release
		return htmlResponse(req, `<title>Shared title</title>`), nil
	}))

	const requestCount = 20
	var waitGroup sync.WaitGroup
	errorsChannel := make(chan error, requestCount)
	for range requestCount {
		waitGroup.Go(func() {
			meta, err := fetcher.Get(context.Background(), "http://93.184.216.34/shared")
			if err == nil && meta.Title != "Shared title" {
				err = errors.New("unexpected metadata")
			}
			errorsChannel <- err
		})
	}
	<-started
	close(release)
	waitGroup.Wait()
	close(errorsChannel)
	for err := range errorsChannel {
		require.NoError(t, err)
	}
	require.EqualValues(t, 1, calls.Load())
}

func TestHTMLMetaFetcherLimitsConcurrency(t *testing.T) {
	var active atomic.Int32
	var maximum atomic.Int32
	entered := make(chan struct{}, 12)
	release := make(chan struct{})
	fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		current := active.Add(1)
		for {
			previous := maximum.Load()
			if current <= previous || maximum.CompareAndSwap(previous, current) {
				break
			}
		}
		entered <- struct{}{}
		<-release
		active.Add(-1)
		return htmlResponse(req, `<title>Title</title>`), nil
	}))

	const requestCount = 12
	var waitGroup sync.WaitGroup
	for index := range requestCount {
		waitGroup.Go(func() {
			_, _ = fetcher.Get(context.Background(), "http://93.184.216.34/page?id="+string(rune('a'+index)))
		})
	}
	for range maxConcurrentFetches {
		<-entered
	}
	select {
	case <-entered:
		t.Fatal("more than eight uncached fetches started concurrently")
	case <-time.After(100 * time.Millisecond):
	}
	close(release)
	waitGroup.Wait()
	require.EqualValues(t, maxConcurrentFetches, maximum.Load())
}

func TestHTMLMetaFetcherRejectsUnsafeURLsAndRedirects(t *testing.T) {
	fetcher := NewHTMLMetaFetcher()
	_, err := fetcher.Get(context.Background(), "http://192.168.0.1/page")
	require.ErrorIs(t, err, ErrInternalIP)

	redirect, err := http.NewRequest(http.MethodGet, "http://127.0.0.1/private", nil)
	require.NoError(t, err)
	err = newHTTPClient().CheckRedirect(redirect, nil)
	require.ErrorIs(t, err, ErrInternalIP)
}

func TestValidateURLReservedIPv4Ranges(t *testing.T) {
	tests := []struct {
		ip      string
		blocked bool
	}{
		{"0.0.0.0", true},
		{"0.1.2.3", true},
		{"0.255.255.255", true},
		{"::ffff:0.1.2.3", true},
		{"1.0.0.1", false},
		{"100.63.255.255", false},
		{"100.64.0.0", true},
		{"100.100.100.200", true},
		{"100.127.255.255", true},
		{"100.128.0.0", false},
		{"::ffff:100.64.0.0", true},
		{"::ffff:100.100.100.200", true},
		{"::ffff:100.127.255.255", true},
		{"::ffff:100.128.0.0", false},
	}
	for _, tc := range tests {
		t.Run(tc.ip, func(t *testing.T) {
			target := "http://" + net.JoinHostPort(tc.ip, "80") + "/page"
			err := validateURL(target)
			if tc.blocked {
				require.ErrorIs(t, err, ErrInternalIP)
				redirect, err := http.NewRequest(http.MethodGet, target, nil)
				require.NoError(t, err)
				require.ErrorIs(t, newHTTPClient().CheckRedirect(redirect, nil), ErrInternalIP)
			} else {
				require.NoError(t, err)
			}
		})
	}
}

func TestSecureDialContextRejectsResolvedInternalIP(t *testing.T) {
	originalLookupIPAddr := lookupIPAddr
	originalDialContext := dialContext
	t.Cleanup(func() {
		lookupIPAddr = originalLookupIPAddr
		dialContext = originalDialContext
	})

	for _, ip := range []string{"127.0.0.1", "100.100.100.200", "::ffff:100.100.100.200"} {
		t.Run(ip, func(t *testing.T) {
			dialContext = func(context.Context, string, string) (net.Conn, error) {
				t.Fatal("internal IP should be rejected before dialing")
				return nil, nil
			}
			lookupIPAddr = func(context.Context, string) ([]net.IPAddr, error) {
				return []net.IPAddr{{IP: net.ParseIP(ip)}}, nil
			}
			_, err := secureDialContext(context.Background(), "tcp", "rebind.example:80")
			require.ErrorIs(t, err, ErrInternalIP)
			_, err = secureDialContext(context.Background(), "tcp", net.JoinHostPort(ip, "80"))
			require.ErrorIs(t, err, ErrInternalIP)
		})
	}
}

func TestSecureDialContextDialsResolvedIP(t *testing.T) {
	originalLookupIPAddr := lookupIPAddr
	originalDialContext := dialContext
	t.Cleanup(func() {
		lookupIPAddr = originalLookupIPAddr
		dialContext = originalDialContext
	})

	lookupIPAddr = func(context.Context, string) ([]net.IPAddr, error) {
		return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}}, nil
	}

	var dialedAddress string
	dialContext = func(_ context.Context, _ string, address string) (net.Conn, error) {
		dialedAddress = address
		clientConn, serverConn := net.Pipe()
		t.Cleanup(func() {
			clientConn.Close()
			serverConn.Close()
		})
		return clientConn, nil
	}

	conn, err := secureDialContext(context.Background(), "tcp", "rebind.example:80")
	require.NoError(t, err)
	require.NotNil(t, conn)
	require.Equal(t, "93.184.216.34:80", dialedAddress)
}

func extractTestMetadata(t *testing.T, markup string) *HTMLMeta {
	t.Helper()
	document, err := html.Parse(strings.NewReader(markup))
	require.NoError(t, err)
	sources, _ := extractDocumentMetadata(document)
	pageURL, err := url.Parse("https://example.com/posts/page")
	require.NoError(t, err)
	return mergeMetadata(pageURL, metadataSource{}, sources.openGraph, sources.twitter, sources.jsonLD, sources.standard, sources.semantic, sources.jsonLDOther)
}

func TestHTMLMetaFetcherYouTubeUsesOEmbed(t *testing.T) {
	for _, videoURL := range []string{
		"https://www.youtube.com/watch?v=iFmphiZhIKA",
		"https://m.youtube.com/watch?v=iFmphiZhIKA",
		"https://youtu.be/iFmphiZhIKA",
	} {
		t.Run(videoURL, func(t *testing.T) {
			fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
				if req.URL.Host != "www.youtube.com" || req.URL.Path != "/oembed" {
					return nil, errors.New("unexpected request to " + req.URL.String())
				}
				require.Equal(t, videoURL, req.URL.Query().Get("url"))
				return response(req, http.StatusOK, "application/json",
					`{"type":"video","title":"Video title","thumbnail_url":"https://i.ytimg.com/vi/iFmphiZhIKA/hqdefault.jpg"}`), nil
			}))

			meta, err := fetcher.Get(context.Background(), videoURL)
			require.NoError(t, err)
			require.Equal(t, &HTMLMeta{Title: "Video title", Image: "https://i.ytimg.com/vi/iFmphiZhIKA/hqdefault.jpg"}, meta)
		})
	}
}

func TestHTMLMetaFetcherYouTubeFallsBackToHTML(t *testing.T) {
	fetcher := newTestFetcher(roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == "/oembed" {
			return response(req, http.StatusNotFound, "text/html", ""), nil
		}
		return response(req, http.StatusOK, "text/html", `<title>Channel</title>`), nil
	}))

	meta, err := fetcher.Get(context.Background(), "https://www.youtube.com/@memos")
	require.NoError(t, err)
	require.Equal(t, "Channel", meta.Title)
}

func newTestFetcher(transport http.RoundTripper) *HTMLMetaFetcher {
	fetcher := NewHTMLMetaFetcher()
	fetcher.client = &http.Client{Transport: transport}
	return fetcher
}

func htmlResponse(request *http.Request, body string) *http.Response {
	return response(request, http.StatusOK, "text/html; charset=utf-8", body)
}

func response(request *http.Request, statusCode int, contentType, body string) *http.Response {
	return &http.Response{
		StatusCode: statusCode,
		Status:     http.StatusText(statusCode),
		Header:     http.Header{"Content-Type": []string{contentType}},
		Body:       io.NopCloser(strings.NewReader(body)),
		Request:    request,
	}
}

type countingReadCloser struct {
	*strings.Reader
	bytesRead int64
}

func (reader *countingReadCloser) Read(buffer []byte) (int, error) {
	count, err := reader.Reader.Read(buffer)
	reader.bytesRead += int64(count)
	return count, err
}

func (*countingReadCloser) Close() error {
	return nil
}

func TestIsInternalIP(t *testing.T) {
	tests := []struct {
		name     string
		ip       string
		internal bool
	}{
		{name: "loopback", ip: "127.0.0.1", internal: true},
		{name: "private 10", ip: "10.0.0.1", internal: true},
		{name: "private 172", ip: "172.16.0.1", internal: true},
		{name: "private 192", ip: "192.168.1.1", internal: true},
		{name: "link local imds", ip: "169.254.169.254", internal: true},
		{name: "unspecified", ip: "0.0.0.0", internal: true},
		{name: "cgnat lower bound", ip: "100.64.0.1", internal: true},
		{name: "cgnat alibaba metadata", ip: "100.100.100.200", internal: true},
		{name: "cgnat upper bound", ip: "100.127.255.255", internal: true},
		{name: "mapped ipv6 cgnat", ip: "::ffff:100.100.100.200", internal: true},
		{name: "ipv6 loopback", ip: "::1", internal: true},
		{name: "below cgnat", ip: "100.63.255.255", internal: false},
		{name: "above cgnat", ip: "100.128.0.0", internal: false},
		{name: "public dns", ip: "8.8.8.8", internal: false},
		{name: "public example", ip: "93.184.216.34", internal: false},
		{name: "ipv6 public", ip: "2606:4700:4700::1111", internal: false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			require.Equal(t, test.internal, isInternalIP(net.ParseIP(test.ip)))
		})
	}
}

func TestHTMLMetaFetcherGetRejectsResolvedCGNAT(t *testing.T) {
	originalLookupIPAddr := lookupIPAddr
	originalDialContext := dialContext
	t.Cleanup(func() {
		lookupIPAddr = originalLookupIPAddr
		dialContext = originalDialContext
	})

	lookupIPAddr = func(context.Context, string) ([]net.IPAddr, error) {
		return []net.IPAddr{{IP: net.ParseIP("100.100.100.200")}}, nil
	}
	var dialed atomic.Bool
	dialContext = func(context.Context, string, string) (net.Conn, error) {
		dialed.Store(true)
		return nil, errors.New("unexpected dial")
	}

	_, err := NewHTMLMetaFetcher().Get(context.Background(), "http://rebind.example/page")
	require.ErrorIs(t, err, ErrInternalIP)
	require.False(t, dialed.Load())
}

func TestValidateAndNormalizeURLRejectScopedIPv6AndMulticast(t *testing.T) {
	internalURLs := []string{
		"http://[fe80::1%25eth0]/page",
		"http://[fe80::1%25eth0]:80/page",
		"http://[::1%25lo0]/page",
		"http://[::ffff:127.0.0.1%25lo0]/page",
		"http://224.0.0.1/page",
		"http://224.0.0.251/page",
		"http://[ff02::1]/page",
		"http://[ff01::1]/page",
		"http://255.255.255.255/page",
		"http://[::ffff:255.255.255.255]/page",
	}
	for _, target := range internalURLs {
		t.Run(target, func(t *testing.T) {
			require.ErrorIs(t, validateURL(target), ErrInternalIP)
			_, err := normalizeURL(target)
			require.ErrorIs(t, err, ErrInternalIP)

			redirect, err := http.NewRequest(http.MethodGet, target, nil)
			require.NoError(t, err)
			require.ErrorIs(t, newHTTPClient().CheckRedirect(redirect, nil), ErrInternalIP)
		})
	}

	t.Run("scoped public IPv6 literal rejected", func(t *testing.T) {
		target := "http://[2606:4700:4700::1111%25eth0]:80/page"
		require.Error(t, validateURL(target))
		_, err := normalizeURL(target)
		require.Error(t, err)
	})
}

func TestSecureDialContextRejectsScopedIPv6WithoutLookup(t *testing.T) {
	originalLookupIPAddr := lookupIPAddr
	originalDialContext := dialContext
	t.Cleanup(func() {
		lookupIPAddr = originalLookupIPAddr
		dialContext = originalDialContext
	})

	lookupIPAddr = func(context.Context, string) ([]net.IPAddr, error) {
		t.Fatal("scoped IP literal should be rejected before DNS lookup")
		return nil, nil
	}
	dialContext = func(context.Context, string, string) (net.Conn, error) {
		t.Fatal("disallowed address should be rejected before dialing")
		return nil, nil
	}

	for _, addr := range []string{"[fe80::1%eth0]:80", "[::1%lo0]:80", "[ff02::1]:80", "255.255.255.255:80"} {
		_, err := secureDialContext(context.Background(), "tcp", addr)
		require.ErrorIs(t, err, ErrInternalIP, addr)
	}

	_, err := secureDialContext(context.Background(), "tcp", "[2606:4700:4700::1111%eth0]:80")
	require.Error(t, err)

	lookupIPAddr = func(context.Context, string) ([]net.IPAddr, error) {
		return []net.IPAddr{{IP: net.ParseIP("2606:4700:4700::1111"), Zone: "eth0"}}, nil
	}
	_, err = secureDialContext(context.Background(), "tcp", "scoped.example:80")
	require.Error(t, err)
}
