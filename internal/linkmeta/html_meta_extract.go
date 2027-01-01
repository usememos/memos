package linkmeta

import (
	"bytes"
	"encoding/json"
	"maps"
	"mime"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/pkg/errors"
	"golang.org/x/net/html"
)

var htmlEntityRegexp = regexp.MustCompile(`&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);`)

const (
	maxTitleRunes          = 200
	maxDescriptionRunes    = 300
	minSemanticTextRunes   = 40
	minSemanticImagePixels = 48
	maxImageURLBytes       = 2048
)

type metadataSource struct {
	title       string
	description string
	image       string
}

type documentMetadata struct {
	openGraph metadataSource
	twitter   metadataSource
	jsonLD    metadataSource
	standard  metadataSource
	semantic  metadataSource
	// jsonLDOther is JSON-LD about something that may not be the page, such as
	// its publisher.
	jsonLDOther metadataSource
	baseHref    string
}

func extractDocumentMetadata(document *html.Node) (documentMetadata, string) {
	var sources documentMetadata
	var oEmbedEndpoint string
	var jsonLDScripts []string

	walkNodes(document, func(node *html.Node) {
		if node.Type != html.ElementNode {
			return
		}
		switch strings.ToLower(node.Data) {
		case "title":
			// Foreign-content titles (inline SVG/MathML accessibility labels)
			// are not the document title.
			if node.Namespace == "" {
				setIfEmpty(&sources.standard.title, nodeText(node))
			}
		case "base":
			setIfEmpty(&sources.baseHref, firstAttribute(node, "href"))
		case "meta":
			name := strings.ToLower(strings.TrimSpace(firstAttribute(node, "property", "name")))
			content := firstAttribute(node, "content")
			switch name {
			case "og:title":
				setIfEmpty(&sources.openGraph.title, content)
			case "og:description":
				setIfEmpty(&sources.openGraph.description, content)
			case "og:image", "og:image:url", "og:image:secure_url":
				setImageIfEmpty(&sources.openGraph.image, content)
			case "twitter:title":
				setIfEmpty(&sources.twitter.title, content)
			case "twitter:description":
				setIfEmpty(&sources.twitter.description, content)
			case "twitter:image", "twitter:image:src":
				setImageIfEmpty(&sources.twitter.image, content)
			case "description":
				setIfEmpty(&sources.standard.description, content)
			case "title", "name", "headline":
				setIfEmpty(&sources.standard.title, content)
			case "image":
				setImageIfEmpty(&sources.standard.image, content)
			default:
			}
		case "link":
			rels := strings.Fields(strings.ToLower(firstAttribute(node, "rel")))
			if containsString(rels, "image_src") {
				setImageIfEmpty(&sources.standard.image, firstAttribute(node, "href"))
			}
			if oEmbedEndpoint == "" && containsString(rels, "alternate") {
				mediaType := firstAttribute(node, "type")
				if isJSONOEmbedMediaType(mediaType) {
					oEmbedEndpoint = firstAttribute(node, "href")
				}
			}
		case "script":
			if isJSONLDMediaType(firstAttribute(node, "type")) {
				jsonLDScripts = append(jsonLDScripts, rawNodeText(node))
			}
		default:
		}
	})

	sources.jsonLD, sources.jsonLDOther = extractJSONLDMetadata(jsonLDScripts)
	sources.semantic = extractSemanticMetadata(document)
	return sources, oEmbedEndpoint
}

func mergeMetadata(pageURL *url.URL, sources ...metadataSource) *HTMLMeta {
	meta := &HTMLMeta{}
	for _, source := range sources {
		setIfEmpty(&meta.Title, source.title)
		setIfEmpty(&meta.Description, source.description)
		if meta.Image == "" {
			image := resolveHTTPURL(pageURL, source.image)
			if len(image) <= maxImageURLBytes {
				meta.Image = image
			}
		}
	}
	meta.Title = truncateText(normalizeWhitespace(meta.Title), maxTitleRunes)
	meta.Description = truncateText(normalizeWhitespace(meta.Description), maxDescriptionRunes)
	// A truncated URL would be broken, so oversized image URLs are dropped
	// rather than shortened.
	if len(meta.Image) > maxImageURLBytes {
		meta.Image = ""
	}
	return meta
}

func extractOEmbedMetadata(data []byte, baseURL *url.URL) (metadataSource, error) {
	var payload struct {
		Type         string `json:"type"`
		Title        string `json:"title"`
		Description  string `json:"description"`
		ThumbnailURL string `json:"thumbnail_url"`
		URL          string `json:"url"`
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	if err := decoder.Decode(&payload); err != nil {
		return metadataSource{}, errors.Wrap(err, "failed to decode oEmbed response")
	}
	image := resolveHTTPURL(baseURL, payload.ThumbnailURL)
	if image == "" && strings.EqualFold(payload.Type, "photo") {
		image = resolveHTTPURL(baseURL, payload.URL)
	}
	return metadataSource{
		// WordPress sends its rendered title, with entities such as "&#8217;".
		title:       decodeHTMLEntities(payload.Title),
		description: payload.Description,
		image:       image,
	}, nil
}

// extractJSONLDMetadata returns the best object that describes the page and,
// separately, the best object of any other type. The latter is often the site,
// its publisher, or an author, so it must not replace the page's own title.
func extractJSONLDMetadata(scripts []string) (page, other metadataSource) {
	pageScore, otherScore := -1, -1
	for _, script := range scripts {
		var value any
		decoder := json.NewDecoder(strings.NewReader(script))
		if err := decoder.Decode(&value); err != nil {
			continue
		}
		walkJSONLD(value, func(object map[string]any) {
			candidate := metadataSource{
				title:       decodeHTMLEntities(firstJSONString(object["headline"], object["name"])),
				description: decodeHTMLEntities(firstJSONString(object["description"])),
				image:       jsonLDImage(object["image"]),
			}
			if candidate.image == "" {
				candidate.image = jsonLDImage(object["thumbnailUrl"])
			}
			if candidate == (metadataSource{}) {
				return
			}
			best, bestScore := &page, &pageScore
			score := jsonLDTypeScore(object["@type"])
			if score == 0 {
				best, bestScore = &other, &otherScore
			}
			if candidate.title != "" {
				score++
			}
			if candidate.description != "" {
				score++
			}
			if candidate.image != "" {
				score++
			}
			if score > *bestScore {
				*best = candidate
				*bestScore = score
			}
		})
	}
	return page, other
}

func walkJSONLD(value any, visit func(map[string]any)) {
	switch typed := value.(type) {
	case []any:
		for _, item := range typed {
			walkJSONLD(item, visit)
		}
	case map[string]any:
		// A list and its entries, such as the "Home" of a breadcrumb trail,
		// describe other pages. A page that is also a list describes itself.
		isList := isJSONLDList(typed["@type"])
		if !isList || jsonLDTypeScore(typed["@type"]) > 0 {
			visit(typed)
		}
		// Sorted keys keep the choice between equal candidates stable.
		for _, key := range slices.Sorted(maps.Keys(typed)) {
			if isList && key == "itemListElement" {
				continue
			}
			walkJSONLD(typed[key], visit)
		}
	default:
	}
}

func isJSONLDList(value any) bool {
	return slices.ContainsFunc(jsonLDStrings(value), func(name string) bool {
		switch trimSchemaOrgPrefix(strings.ToLower(name)) {
		case "breadcrumblist", "itemlist":
			return true
		}
		return false
	})
}

// trimSchemaOrgPrefix shortens a full type URL, such as
// "https://schema.org/itemlist", to the name of the type.
func trimSchemaOrgPrefix(name string) string {
	if _, address, ok := strings.Cut(name, "://"); ok {
		if short, ok := strings.CutPrefix(address, "schema.org/"); ok {
			return short
		}
	}
	return name
}

func jsonLDTypeScore(value any) int {
	types := jsonLDStrings(value)
	for _, value := range types {
		switch trimSchemaOrgPrefix(strings.ToLower(value)) {
		case "article", "newsarticle", "blogposting", "socialmediaposting", "product", "videoobject", "movie", "book", "event", "recipe":
			return 20
		case "creativework", "webpage", "profilepage", "aboutpage", "collectionpage":
			return 10
		}
	}
	return 0
}

func jsonLDImage(value any) string {
	switch typed := value.(type) {
	case string:
		if isPotentialHTTPURL(typed) {
			return typed
		}
	case []any:
		for _, item := range typed {
			if image := jsonLDImage(item); image != "" {
				return image
			}
		}
	case map[string]any:
		// "@id" is deliberately excluded: it is a node reference (often the
		// page's own URL plus a fragment), not an image location.
		for _, candidate := range []any{typed["url"], typed["contentUrl"]} {
			if image := jsonLDImage(candidate); image != "" {
				return image
			}
		}
	default:
	}
	return ""
}

func firstJSONString(values ...any) string {
	for _, value := range values {
		for _, candidate := range jsonLDStrings(value) {
			if strings.TrimSpace(candidate) != "" {
				return candidate
			}
		}
	}
	return ""
}

func jsonLDStrings(value any) []string {
	switch typed := value.(type) {
	case string:
		return []string{typed}
	case []any:
		var result []string
		for _, item := range typed {
			result = append(result, jsonLDStrings(item)...)
		}
		return result
	}
	return nil
}

func extractSemanticMetadata(document *html.Node) metadataSource {
	root := firstElement(document, "main", "article")
	if root == nil {
		root = firstElement(document, "body")
	}
	if root == nil {
		return metadataSource{}
	}

	var source metadataSource
	walkRenderedNodes(root, func(node *html.Node) {
		if node.Type != html.ElementNode {
			return
		}
		switch strings.ToLower(node.Data) {
		case "h1":
			setIfEmpty(&source.title, nodeText(node))
		case "p":
			text := normalizeWhitespace(nodeText(node))
			if source.description == "" && utf8.RuneCountInString(text) >= minSemanticTextRunes {
				source.description = text
			}
		case "img":
			if !isIconSized(node) {
				setImageIfEmpty(&source.image, firstAttribute(node, "src"))
			}
		default:
		}
	})
	return source
}

// isIconSized reports whether an image declares a size too small for a preview,
// as notice icons, badges, and tracking pixels do. An image without a size in
// pixels is not assumed to be small.
func isIconSized(image *html.Node) bool {
	for _, name := range []string{"width", "height"} {
		value := strings.TrimSuffix(strings.TrimSpace(firstAttribute(image, name)), "px")
		if pixels, err := strconv.Atoi(value); err == nil && pixels < minSemanticImagePixels {
			return true
		}
	}
	return false
}

func resolveHTTPURL(baseURL *url.URL, candidate string) string {
	candidate = strings.TrimSpace(candidate)
	if candidate == "" {
		return ""
	}
	parsed, err := url.Parse(candidate)
	if err != nil {
		return ""
	}
	if baseURL != nil {
		parsed = baseURL.ResolveReference(parsed)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return ""
	}
	if parsed.Hostname() == "" {
		return ""
	}
	return parsed.String()
}

// x/net/html stores inert template content as children. Keep declarative
// shadow roots, whose contents can be visible on the page.
func isInertTemplate(node *html.Node) bool {
	if node.Type != html.ElementNode || node.Namespace != "" || node.Data != "template" {
		return false
	}
	mode := firstAttribute(node, "shadowrootmode")
	return !strings.EqualFold(mode, "open") && !strings.EqualFold(mode, "closed")
}

func walkNodes(node *html.Node, visit func(*html.Node)) {
	if node == nil || isInertTemplate(node) {
		return
	}
	visit(node)
	for child := node.FirstChild; child != nil; child = child.NextSibling {
		walkNodes(child, visit)
	}
}

// walkRenderedNodes visits root and its descendants, skipping the subtree of
// any unrendered element below root.
func walkRenderedNodes(root *html.Node, visit func(*html.Node)) {
	if root == nil {
		return
	}
	var walk func(*html.Node)
	walk = func(node *html.Node) {
		if node != root && isUnrenderedElement(node) {
			return
		}
		visit(node)
		for child := node.FirstChild; child != nil; child = child.NextSibling {
			walk(child)
		}
	}
	walk(root)
}

// firstElement prefers earlier names over document order: all matches for
// names[0] outrank any match for names[1].
func firstElement(node *html.Node, names ...string) *html.Node {
	for _, name := range names {
		var result *html.Node
		walkNodes(node, func(candidate *html.Node) {
			if result != nil || candidate.Type != html.ElementNode {
				return
			}
			if strings.EqualFold(candidate.Data, name) {
				result = candidate
			}
		})
		if result != nil {
			return result
		}
	}
	return nil
}

func firstAttribute(node *html.Node, names ...string) string {
	for _, name := range names {
		for _, attribute := range node.Attr {
			if strings.EqualFold(attribute.Key, name) {
				return attribute.Val
			}
		}
	}
	return ""
}

// isUnrenderedElement reports whether an element's subtree should be skipped
// when reading visible page content. Wikipedia, for example, puts
// style elements inside its paragraphs.
func isUnrenderedElement(node *html.Node) bool {
	if node == nil || node.Type != html.ElementNode {
		return false
	}
	switch strings.ToLower(node.Data) {
	case "style", "script", "noscript":
		return true
	case "template":
		return isInertTemplate(node)
	case "title", "desc":
		return node.Namespace == "svg"
	default:
		return false
	}
}

// rawNodeText returns the text inside node. Unrendered elements below it are
// skipped, but node itself may be one, such as a JSON-LD script.
func rawNodeText(node *html.Node) string {
	var builder strings.Builder
	walkRenderedNodes(node, func(candidate *html.Node) {
		if candidate.Type == html.TextNode {
			builder.WriteString(candidate.Data)
		} else if candidate.Type == html.ElementNode && candidate.Data == "br" {
			builder.WriteByte('\n')
		}
	})
	return builder.String()
}

func nodeText(node *html.Node) string {
	return normalizeWhitespace(rawNodeText(node))
}

func normalizeWhitespace(value string) string {
	return strings.Join(strings.FieldsFunc(value, unicode.IsSpace), " ")
}

func truncateText(value string, maximum int) string {
	runes := []rune(value)
	if len(runes) <= maximum {
		return value
	}
	return strings.TrimSpace(string(runes[:maximum-1])) + "…"
}

func setIfEmpty(target *string, value string) {
	if *target == "" && strings.TrimSpace(value) != "" {
		*target = value
	}
}

func setImageIfEmpty(target *string, value string) {
	if *target == "" && isPotentialHTTPURL(value) {
		*target = value
	}
}

func isPotentialHTTPURL(value string) bool {
	value = strings.TrimSpace(value)
	if value == "" {
		return false
	}
	parsed, err := url.Parse(value)
	if err != nil {
		return false
	}
	if parsed.Scheme == "" {
		return !strings.HasPrefix(value, "//") || parsed.Hostname() != ""
	}
	return (parsed.Scheme == "http" || parsed.Scheme == "https") && parsed.Hostname() != ""
}

func containsString(values []string, expected string) bool {
	return slices.Contains(values, expected)
}

func isJSONOEmbedMediaType(value string) bool {
	mediaType, _, err := mime.ParseMediaType(value)
	return err == nil && strings.EqualFold(mediaType, "application/json+oembed")
}

func isJSONLDMediaType(value string) bool {
	mediaType, _, err := mime.ParseMediaType(value)
	return err == nil && strings.EqualFold(mediaType, "application/ld+json")
}

// resolveDocumentBase applies the document's <base href>, falling back to the
// final response URL when the base is missing or not an absolute http(s) URL.
func resolveDocumentBase(pageURL *url.URL, baseHref string) *url.URL {
	baseHref = strings.TrimSpace(baseHref)
	if baseHref == "" {
		return pageURL
	}
	parsed, err := url.Parse(baseHref)
	if err != nil {
		return pageURL
	}
	resolved := pageURL.ResolveReference(parsed)
	if (resolved.Scheme != "http" && resolved.Scheme != "https") || resolved.Hostname() == "" {
		return pageURL
	}
	return resolved
}

func decodeHTMLEntities(text string) string {
	return htmlEntityRegexp.ReplaceAllStringFunc(text, decodeHTMLEntity)
}

// decodeHTMLEntity decodes a complete entity and returns any other text as it is.
// UnescapeString also reads the "&copy" in "&copywriting;" as an entity. No entity
// stands for more than two characters, so a longer result has text left over.
func decodeHTMLEntity(entity string) string {
	if decoded := html.UnescapeString(entity); utf8.RuneCountInString(decoded) <= 2 {
		return decoded
	}
	return entity
}
