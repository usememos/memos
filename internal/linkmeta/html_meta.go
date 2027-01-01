package linkmeta

import (
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/pkg/errors"
	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"
	"golang.org/x/sync/semaphore"
	"golang.org/x/sync/singleflight"
	textencoding "golang.org/x/text/encoding"
	"golang.org/x/text/encoding/charmap"
	"golang.org/x/text/transform"
)

// ErrInternalIP indicates that a link preview target resolves to a disallowed internal address.
var ErrInternalIP = errors.New("internal IP addresses are not allowed")

const (
	defaultLinkPreviewUserAgent = "MemosBot/1.0 (+https://usememos.com)"

	initialHTMLMetaBytes = 512 * 1024
	maxHTMLMetaBytes     = 2 * 1024 * 1024
	maxOEmbedBytes       = 128 * 1024
	maxCacheEntries      = 1000
	maxConcurrentFetches = 8
	fetchTimeout         = 5 * time.Second
	successCacheTTL      = 24 * time.Hour
	failureCacheTTL      = time.Minute
)

var (
	lookupIPAddr = net.DefaultResolver.LookupIPAddr
	dialContext  = (&net.Dialer{
		Timeout:   30 * time.Second,
		KeepAlive: 30 * time.Second,
	}).DialContext
)

func newHTTPClient() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.DialContext = secureDialContext

	return &http.Client{
		Transport: transport,
		Timeout:   fetchTimeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if err := validateURL(req.URL.String()); err != nil {
				return errors.Wrap(err, "redirect to internal IP")
			}
			if len(via) >= 10 {
				return errors.New("too many redirects")
			}
			return nil
		},
	}
}

func secureDialContext(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, errors.Wrap(err, "invalid address")
	}

	ips, err := resolveAllowedIPs(ctx, host)
	if err != nil {
		return nil, err
	}

	var dialErr error
	for _, ip := range ips {
		conn, err := dialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		if err == nil {
			return conn, nil
		}
		dialErr = err
	}
	return nil, dialErr
}

func parseHostAddr(host string) (netip.Addr, bool) {
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return netip.Addr{}, false
	}
	return addr, true
}

func resolveAllowedIPs(ctx context.Context, host string) ([]net.IP, error) {
	if addr, ok := parseHostAddr(host); ok {
		ip := net.IP(addr.WithZone("").Unmap().AsSlice())
		if isInternalIP(ip) {
			return nil, errors.Wrap(ErrInternalIP, addr.String())
		}
		if addr.Zone() != "" {
			return nil, errors.New("scoped IP addresses are not allowed")
		}
		return []net.IP{ip}, nil
	}

	addrs, err := lookupIPAddr(ctx, host)
	if err != nil {
		return nil, errors.Errorf("failed to resolve hostname: %v", err)
	}

	ips := make([]net.IP, 0, len(addrs))
	for _, addr := range addrs {
		ip := addr.IP
		if ip == nil {
			continue
		}
		if isInternalIP(ip) {
			return nil, errors.Wrapf(ErrInternalIP, "host=%s, ip=%s", host, ip.String())
		}
		if addr.Zone != "" {
			return nil, errors.Errorf("host=%s resolved to scoped IP address %s%%%s", host, ip.String(), addr.Zone)
		}
		ips = append(ips, ip)
	}
	if len(ips) == 0 {
		return nil, errors.New("hostname resolved to no addresses")
	}

	return ips, nil
}

func isInternalIP(ip net.IP) bool {
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsInterfaceLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return true
	}
	// IsUnspecified covers only 0.0.0.0, but the kernel dials the local host
	// for all of "this network" (0.0.0.0/8). IsPrivate excludes RFC 6598
	// shared address space (100.64.0.0/10) and limited broadcast (255.255.255.255).
	// To4 also covers IPv4-mapped IPv6 addresses.
	ipv4 := ip.To4()
	if ipv4 == nil {
		return false
	}
	return ipv4[0] == 0 ||
		(ipv4[0] == 100 && ipv4[1] >= 64 && ipv4[1] <= 127) ||
		(ipv4[0] == 255 && ipv4[1] == 255 && ipv4[2] == 255 && ipv4[3] == 255)
}

func validateURL(urlStr string) error {
	u, err := url.Parse(urlStr)
	if err != nil {
		return errors.New("invalid URL format")
	}

	if u.Scheme != "http" && u.Scheme != "https" {
		return errors.New("only http/https protocols are allowed")
	}

	host := u.Hostname()
	if host == "" {
		return errors.New("empty hostname")
	}

	if addr, ok := parseHostAddr(host); ok {
		if isInternalIP(net.IP(addr.WithZone("").Unmap().AsSlice())) {
			return errors.Wrap(ErrInternalIP, addr.String())
		}
		if addr.Zone() != "" {
			return errors.New("scoped IP addresses are not allowed")
		}
	}

	return nil
}

// HTMLMeta contains metadata used to build a link preview.
type HTMLMeta struct {
	Title       string `json:"title"`
	Description string `json:"description"`
	Image       string `json:"image"`
}

type cacheEntry struct {
	meta      *HTMLMeta
	err       error
	expiresAt time.Time
	storedAt  time.Time
}

// HTMLMetaFetcher fetches and caches standards-based link preview metadata.
type HTMLMetaFetcher struct {
	client    *http.Client
	semaphore *semaphore.Weighted
	group     singleflight.Group
	now       func() time.Time

	cacheMu sync.Mutex
	cache   map[string]cacheEntry
}

// NewHTMLMetaFetcher creates a link preview fetcher with an SSRF-safe HTTP client.
func NewHTMLMetaFetcher() *HTMLMetaFetcher {
	return &HTMLMetaFetcher{
		client:    newHTTPClient(),
		semaphore: semaphore.NewWeighted(maxConcurrentFetches),
		now:       time.Now,
		cache:     make(map[string]cacheEntry),
	}
}

// Get fetches metadata for a URL.
func (f *HTMLMetaFetcher) Get(ctx context.Context, urlStr string) (*HTMLMeta, error) {
	key, err := normalizeURL(urlStr)
	if err != nil {
		return nil, err
	}
	if meta, ok, err := f.getCached(key); ok {
		return meta, err
	}

	resultChannel := f.group.DoChan(key, func() (any, error) {
		if meta, ok, err := f.getCached(key); ok {
			return meta, err
		}

		// The flight is shared by every coalesced waiter, so one caller's
		// cancellation must not abort it for the remaining waiters. The single
		// deadline covers both queueing and outbound requests.
		flightContext, cancel := context.WithTimeout(context.WithoutCancel(ctx), fetchTimeout)
		defer cancel()
		if err := f.semaphore.Acquire(flightContext, 1); err != nil {
			return nil, err
		}
		defer f.semaphore.Release(1)

		meta, err := f.fetch(flightContext, key)
		if err == nil {
			f.setCached(key, meta, nil, successCacheTTL)
		} else {
			f.setCached(key, nil, err, failureCacheTTL)
		}
		return meta, err
	})

	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case result := <-resultChannel:
		if result.Err != nil {
			return nil, result.Err
		}
		meta, ok := result.Val.(*HTMLMeta)
		if !ok {
			return nil, errors.New("invalid link metadata result")
		}
		return cloneHTMLMeta(meta), nil
	}
}

// youTubeOEmbedURL is YouTube's oEmbed endpoint. Watch pages open with a
// ~700 KB inline script, so their metadata lies beyond maxHTMLMetaBytes.
const youTubeOEmbedURL = "https://www.youtube.com/oembed"

var youTubeHosts = map[string]bool{
	"youtube.com":     true,
	"www.youtube.com": true,
	"m.youtube.com":   true,
	"youtu.be":        true,
}

// youTubeOEmbedEndpoint returns the oEmbed endpoint for YouTube URLs, or "" for other hosts.
func youTubeOEmbedEndpoint(urlStr string) string {
	parsed, err := url.Parse(urlStr)
	if err != nil || !youTubeHosts[parsed.Hostname()] {
		return ""
	}
	return youTubeOEmbedURL + "?" + url.Values{"format": {"json"}, "url": {urlStr}}.Encode()
}

func (f *HTMLMetaFetcher) fetch(ctx context.Context, urlStr string) (*HTMLMeta, error) {
	if endpoint := youTubeOEmbedEndpoint(urlStr); endpoint != "" {
		// Non-video YouTube pages have no oEmbed; fall back to the HTML document.
		if oEmbed, err := f.fetchOEmbed(ctx, endpoint); err == nil {
			if pageURL, err := url.Parse(urlStr); err == nil {
				return mergeMetadata(pageURL, oEmbed), nil
			}
		}
	}

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, urlStr, nil)
	if err != nil {
		return nil, errors.Wrap(err, "failed to create link preview request")
	}
	setRequestHeaders(request, "text/html, application/xhtml+xml;q=0.9, */*;q=0.1")

	response, err := f.client.Do(request)
	if err != nil {
		return nil, errors.Wrap(err, "failed to fetch link preview")
	}
	defer response.Body.Close()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return nil, errors.Errorf("unexpected HTTP status: %s", response.Status)
	}

	mediaType, err := getMediatype(response)
	if err != nil {
		return nil, err
	}
	if mediaType != "text/html" && mediaType != "application/xhtml+xml" {
		return nil, errors.New("not a HTML page")
	}

	// The HTML parser assumes UTF-8, but a page may declare another charset in
	// its Content-Type header, a BOM or its own meta tag. Decoding keeps
	// non-ASCII titles and descriptions intact instead of rendering mojibake.
	// Each chunk is decoded from the raw bytes so the read caps still apply.
	rawBody, err := io.ReadAll(io.LimitReader(response.Body, initialHTMLMetaBytes))
	if err != nil {
		return nil, errors.Wrap(err, "failed to read HTML")
	}
	htmlBody, err := decodeHTML(rawBody, response.Header.Get("Content-Type"), len(rawBody) == initialHTMLMetaBytes)
	if err != nil {
		return nil, err
	}
	pageURL, err := finalResponseURL(response, urlStr)
	if err != nil {
		return nil, err
	}

	var fetchedOEmbedEndpoint string
	var fetchedOEmbed metadataSource
	// extract also reports whether the page itself supplied a title and an image.
	extract := func() (*HTMLMeta, bool, error) {
		document, err := html.Parse(bytes.NewReader(htmlBody))
		if err != nil {
			return nil, false, errors.Wrap(err, "failed to parse HTML")
		}
		sources, oEmbedEndpoint := extractDocumentMetadata(document)
		baseURL := resolveDocumentBase(pageURL, sources.baseHref)
		var oEmbed metadataSource
		if endpoint := resolveHTTPURL(baseURL, oEmbedEndpoint); endpoint != "" {
			if endpoint != fetchedOEmbedEndpoint {
				// oEmbed is optional enrichment, so its failure must not discard
				// metadata already extracted from the HTML document.
				fetchedOEmbed, _ = f.fetchOEmbed(ctx, endpoint)
				fetchedOEmbedEndpoint = endpoint
			}
			oEmbed = fetchedOEmbed
		}
		candidates := []metadataSource{oEmbed, sources.openGraph, sources.twitter, sources.jsonLD, sources.standard, sources.semantic}
		page := mergeMetadata(baseURL, candidates...)
		complete := page.Title != "" && page.Image != ""
		return mergeMetadata(baseURL, append(candidates, sources.jsonLDOther)...), complete, nil
	}

	meta, complete, err := extract()
	if err != nil || complete || len(rawBody) < initialHTMLMetaBytes {
		return meta, err
	}

	// Metadata can follow a large inline script. Read further only when the
	// initial document lacks a title or image, while keeping a hard byte cap.
	rest, err := io.ReadAll(io.LimitReader(response.Body, maxHTMLMetaBytes-int64(len(rawBody))))
	if err != nil {
		return nil, errors.Wrap(err, "failed to read HTML")
	}
	if len(rest) == 0 {
		return meta, nil
	}
	rawBody = append(rawBody, rest...)
	htmlBody, err = decodeHTML(rawBody, response.Header.Get("Content-Type"), len(rawBody) == maxHTMLMetaBytes)
	if err != nil {
		return nil, err
	}
	meta, _, err = extract()
	return meta, err
}

// decodeHTML converts a document to UTF-8 using the charset declared in the
// Content-Type header, a byte order mark, or the document itself.
func decodeHTML(raw []byte, contentType string, atReadLimit bool) ([]byte, error) {
	if len(raw) == 0 {
		return raw, nil
	}
	encoding, _, _ := charset.DetermineEncoding(raw, contentType)
	if encoding == nil || encoding == textencoding.Nop {
		return raw, nil
	}
	// DetermineEncoding returns the bare charmap only for its Windows-1252
	// fallback. Declarations use the wrapper returned by charset.Lookup.
	if encoding == charmap.Windows1252 {
		sample := raw
		if atReadLimit {
			// The byte cap can cut off the last rune without invalidating the prefix.
			for i := len(sample) - 1; i >= max(0, len(sample)-utf8.UTFMax+1); i-- {
				if utf8.RuneStart(sample[i]) {
					if !utf8.FullRune(sample[i:]) {
						sample = sample[:i]
					}
					break
				}
			}
		}
		if utf8.Valid(sample) {
			return sample, nil
		}
	}
	decoded, _, err := transform.Bytes(encoding.NewDecoder(), raw)
	if err != nil {
		return nil, errors.Wrap(err, "failed to decode HTML")
	}
	return decoded, nil
}

func (f *HTMLMetaFetcher) fetchOEmbed(ctx context.Context, endpoint string) (metadataSource, error) {
	if err := validateURL(endpoint); err != nil {
		return metadataSource{}, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return metadataSource{}, errors.Wrap(err, "failed to create oEmbed request")
	}
	setRequestHeaders(request, "application/json+oembed, application/json;q=0.9")

	response, err := f.client.Do(request)
	if err != nil {
		return metadataSource{}, errors.Wrap(err, "failed to fetch oEmbed endpoint")
	}
	defer response.Body.Close()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return metadataSource{}, errors.Errorf("unexpected oEmbed HTTP status: %s", response.Status)
	}

	mediaType, err := getMediatype(response)
	if err != nil {
		return metadataSource{}, err
	}
	if mediaType != "application/json" && mediaType != "application/json+oembed" && !strings.HasSuffix(mediaType, "+json") {
		return metadataSource{}, errors.New("oEmbed response is not JSON")
	}

	data, err := io.ReadAll(io.LimitReader(response.Body, maxOEmbedBytes+1))
	if err != nil {
		return metadataSource{}, errors.Wrap(err, "failed to read oEmbed response")
	}
	if len(data) > maxOEmbedBytes {
		return metadataSource{}, errors.New("oEmbed response exceeds size limit")
	}

	baseURL, err := finalResponseURL(response, endpoint)
	if err != nil {
		return metadataSource{}, err
	}
	return extractOEmbedMetadata(data, baseURL)
}

func setRequestHeaders(request *http.Request, accept string) {
	request.Header.Set("User-Agent", defaultLinkPreviewUserAgent)
	request.Header.Set("Accept", accept)
}

func (f *HTMLMetaFetcher) getCached(key string) (*HTMLMeta, bool, error) {
	f.cacheMu.Lock()
	defer f.cacheMu.Unlock()

	entry, ok := f.cache[key]
	if !ok {
		return nil, false, nil
	}
	if !f.now().Before(entry.expiresAt) {
		delete(f.cache, key)
		return nil, false, nil
	}
	return cloneHTMLMeta(entry.meta), true, entry.err
}

func (f *HTMLMetaFetcher) setCached(key string, meta *HTMLMeta, err error, ttl time.Duration) {
	f.cacheMu.Lock()
	defer f.cacheMu.Unlock()

	now := f.now()
	if _, exists := f.cache[key]; !exists && len(f.cache) >= maxCacheEntries {
		var oldestKey string
		var oldestTime time.Time
		for candidateKey, entry := range f.cache {
			if oldestKey == "" || entry.storedAt.Before(oldestTime) {
				oldestKey = candidateKey
				oldestTime = entry.storedAt
			}
		}
		delete(f.cache, oldestKey)
	}
	f.cache[key] = cacheEntry{
		meta:      cloneHTMLMeta(meta),
		err:       err,
		expiresAt: now.Add(ttl),
		storedAt:  now,
	}
}

func normalizeURL(urlStr string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(urlStr))
	if err != nil {
		return "", errors.New("invalid URL format")
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	parsed.Host = strings.ToLower(parsed.Host)
	parsed.Fragment = ""
	if parsed.Path == "" {
		parsed.Path = "/"
	}
	port := parsed.Port()
	if (parsed.Scheme == "http" && port == "80") || (parsed.Scheme == "https" && port == "443") {
		parsed.Host = strings.TrimSuffix(parsed.Host, ":"+port)
	}
	if err := validateURL(parsed.String()); err != nil {
		return "", err
	}
	return parsed.String(), nil
}

func finalResponseURL(response *http.Response, fallback string) (*url.URL, error) {
	if response.Request != nil && response.Request.URL != nil {
		return response.Request.URL, nil
	}
	parsed, err := url.Parse(fallback)
	if err != nil {
		return nil, errors.Wrap(err, "invalid response URL")
	}
	return parsed, nil
}

func cloneHTMLMeta(meta *HTMLMeta) *HTMLMeta {
	if meta == nil {
		return nil
	}
	copy := *meta
	return &copy
}
