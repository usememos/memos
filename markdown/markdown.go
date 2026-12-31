package markdown

import (
	"bufio"
	"bytes"
	"cmp"
	"html"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/yuin/goldmark"
	gast "github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	east "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/parser"
	ghtml "github.com/yuin/goldmark/renderer/html"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
	"golang.org/x/text/unicode/norm"

	"github.com/usememos/memos/internal/identifier"
	mast "github.com/usememos/memos/markdown/ast"
	"github.com/usememos/memos/markdown/extensions"
	mparser "github.com/usememos/memos/markdown/parser"
	"github.com/usememos/memos/markdown/renderer"
	storepb "github.com/usememos/memos/proto/gen/store"
)

// ManagedAttachmentReference is an attachment URL embedded using Markdown image syntax.
type ManagedAttachmentReference struct {
	UID string
}

// ExtractedData contains all metadata extracted from markdown in a single pass.
type ExtractedData struct {
	Tags                               []string
	Mentions                           []string
	ImageDestinations                  []string
	ManagedAttachmentReferences        []ManagedAttachmentReference
	InvalidManagedAttachmentReferences []string
	Property                           *storepb.MemoPayload_Property
}

// Service handles markdown metadata extraction.
// It uses goldmark to parse markdown and extract tags, properties, and snippets.
type Service interface {
	// ExtractAll extracts tags, properties, and references in a single parse (most efficient)
	ExtractAll(content []byte) (*ExtractedData, error)

	// ExtractTags returns all #tags found in content
	ExtractTags(content []byte) ([]string, error)

	// ExtractProperties computes boolean properties
	ExtractProperties(content []byte) (*storepb.MemoPayload_Property, error)

	// RenderMarkdown renders goldmark AST back to markdown text
	RenderMarkdown(content []byte) (string, error)

	// GenerateSnippet creates a plain text summary of at most maxLength characters, ending in "…" when cut.
	GenerateSnippet(content []byte, maxLength int) (string, error)

	// ValidateContent checks for syntax errors
	ValidateContent(content []byte) error

	// RenameTag renames all occurrences of oldTag to newTag in content
	RenameTag(content []byte, oldTag, newTag string) (string, error)

	// ReplaceImageDestinations passes the destination of every image in content through replace
	ReplaceImageDestinations(content []byte, replace func(destination string) string) (string, error)
}

// service implements the Service interface.
type service struct {
	md goldmark.Markdown
}

// Option configures the markdown service.
type Option func(*config)

type config struct {
	enableTags     bool
	enableMentions bool
}

// WithTagExtension enables #tag parsing.
func WithTagExtension() Option {
	return func(c *config) {
		c.enableTags = true
	}
}

// WithMentionExtension enables @mention parsing.
func WithMentionExtension() Option {
	return func(c *config) {
		c.enableMentions = true
	}
}

// NewService creates a new markdown service with the given options.
func NewService(opts ...Option) Service {
	cfg := &config{}
	for _, opt := range opts {
		opt(cfg)
	}

	exts := []goldmark.Extender{
		extension.Table,
		extension.Strikethrough,
		extensions.HighlightExtension,
		extensions.TaskListExtension,
		extensions.NewGFMLinkify(),
	}

	// Add custom extensions based on config
	if cfg.enableTags {
		exts = append(exts, extensions.TagExtension)
	}
	if cfg.enableMentions {
		exts = append(exts, extensions.MentionExtension)
	}

	md := goldmark.New(
		goldmark.WithParser(newParser()),
		goldmark.WithExtensions(exts...),
		goldmark.WithParserOptions(
			parser.WithAutoHeadingID(), // Generate heading IDs
		),
	)

	return &service{
		md: md,
	}
}

// newParser returns goldmark's default parser with its link parser replaced by
// the one that records where image descriptions end.
func newParser() parser.Parser {
	inlineParsers := parser.DefaultInlineParsers()
	for i := range inlineParsers {
		if inlineParsers[i].Value == parser.NewLinkParser() {
			inlineParsers[i].Value = mparser.NewLinkParser()
		}
	}
	return parser.NewParser(
		parser.WithBlockParsers(parser.DefaultBlockParsers()...),
		parser.WithInlineParsers(inlineParsers...),
		parser.WithParagraphTransformers(parser.DefaultParagraphTransformers()...),
	)
}

// parse is an internal helper to parse content into AST.
func (s *service) parse(content []byte) (gast.Node, error) {
	reader := text.NewReader(content)
	doc := s.md.Parser().Parse(reader)
	if masked := maskInvalidLinkReferenceDefinitions(doc, content); masked != nil {
		doc = s.md.Parser().Parse(text.NewReader(masked))
	}
	return doc, nil
}

func isTagNodeInLinkOrImage(n gast.Node) bool {
	for parent := n.Parent(); parent != nil; parent = parent.Parent() {
		switch parent.Kind() {
		case gast.KindLink, gast.KindImage:
			return true
		default:
			// Keep walking ancestors.
		}
	}
	return false
}

func asMemoTagNode(n gast.Node) (*mast.TagNode, bool) {
	tagNode, ok := n.(*mast.TagNode)
	if !ok || isTagNodeInLinkOrImage(n) {
		return nil, false
	}
	return tagNode, true
}

func appendTagHierarchy(tags []string, value string) []string {
	// Normalize to NFC so composed and decomposed spellings of the same
	// tag are stored as one tag.
	value = norm.NFC.String(value)
	for offset := 0; ; {
		separator := strings.IndexByte(value[offset:], '/')
		if separator < 0 {
			return append(tags, value)
		}
		offset += separator + 1
		tags = append(tags, value[:offset-1])
	}
}

// ExtractTags returns all #tags found in content.
func (s *service) ExtractTags(content []byte) ([]string, error) {
	root, err := s.parse(content)
	if err != nil {
		return nil, err
	}

	var tags []string
	// Walk the AST to find tag nodes
	err = gast.Walk(root, func(n gast.Node, entering bool) (gast.WalkStatus, error) {
		if !entering {
			return gast.WalkContinue, nil
		}

		if tagNode, ok := asMemoTagNode(n); ok {
			tags = appendTagHierarchy(tags, string(tagNode.Tag))
		}

		return gast.WalkContinue, nil
	})

	if err != nil {
		return nil, err
	}

	// Deduplicate tags while preserving original case
	return uniquePreserveCase(tags), nil
}

// textValue returns the plain text a Text node displays: backslash escapes are
// removed and entity references are decoded, as when the node is rendered.
// Raw text is returned as written; a code span's text comes from codeSpanText.
func textValue(n *gast.Text, source []byte) []byte {
	value := n.Segment.Value(source)
	// The writer also replaces NUL bytes, so text holding one takes the same path.
	if n.IsRaw() || !bytes.ContainsAny(value, "\\&\x00") {
		return value
	}
	// Reuse goldmark's HTML writer so the decoding follows CommonMark exactly
	// (for example, `\&amp;` stays a literal `&amp;`), then turn the HTML it
	// writes back into plain text.
	var rendered bytes.Buffer
	w := bufio.NewWriterSize(&rendered, len(value))
	ghtml.DefaultWriter.Write(w, value)
	_ = w.Flush()
	return []byte(html.UnescapeString(rendered.String()))
}

// codeSpanText returns the plain text a code span displays (CommonMark): its
// content as written, with each line ending shown as a space, and then without
// one space at each end when both ends have one and the content is not all
// spaces.
//
// goldmark does both steps for LF line endings only: it takes the CR of a CRLF
// for content. So the content is read as written and both steps are done here,
// where a CRLF is one line ending.
func codeSpanText(n *gast.CodeSpan, source []byte) []byte {
	first, ok := n.FirstChild().(*gast.Text)
	if !ok {
		return nil
	}
	// The content starts right after the opening backticks, unless goldmark has
	// already cut one byte from each end.
	cut := first.Segment.Start > 0 && source[first.Segment.Start-1] != '`'

	var buf []byte
	for c := n.FirstChild(); c != nil; c = c.NextSibling() {
		t, ok := c.(*gast.Text)
		if !ok {
			continue
		}
		segment := t.Segment
		if cut && t == first {
			segment = segment.WithStart(segment.Start - 1)
		}
		if cut && c.NextSibling() == nil {
			segment = segment.WithStop(segment.Stop + 1)
		}
		// goldmark ends each segment of a span at a line ending.
		value := segment.Value(source)
		if line, ok := bytes.CutSuffix(value, []byte("\n")); ok {
			buf = append(buf, bytes.TrimSuffix(line, []byte("\r"))...)
			buf = append(buf, ' ')
		} else {
			buf = append(buf, value...)
		}
	}

	if end := len(buf) - 1; end > 0 && buf[0] == ' ' && buf[end] == ' ' && len(bytes.TrimLeft(buf, " ")) > 0 {
		buf = buf[1:end]
	}
	return buf
}

var headingBreakPattern = regexp.MustCompile(`[ \t]*\n[ \t\n]*`)

// extractHeadingText extracts plain text content from a heading node. A <br>,
// with any whitespace around it, becomes one space between words.
func extractHeadingText(n gast.Node, source []byte) string {
	var buf strings.Builder
	for child := n.FirstChild(); child != nil; child = child.NextSibling() {
		extractTextFromNode(child, source, &buf)
	}
	return strings.TrimSpace(headingBreakPattern.ReplaceAllString(buf.String(), " "))
}

// extractTextFromNode recursively extracts plain text from a node and its children.
func extractTextFromNode(n gast.Node, source []byte, buf *strings.Builder) {
	switch node := n.(type) {
	case *gast.Text:
		buf.Write(textValue(node, source))
		if node.SoftLineBreak() || node.HardLineBreak() {
			buf.WriteByte(' ')
		}
	case *gast.RawHTML:
		if isBRTag(node, source) {
			buf.WriteByte('\n')
		}
	case *gast.CodeSpan:
		buf.Write(codeSpanText(node, source))
	case *gast.AutoLink:
		buf.Write(node.Label(source))
	case *mast.TagNode:
		if len(node.Source) > 0 {
			buf.Write(node.Source)
		} else {
			buf.WriteByte('#')
			buf.Write(node.Tag)
		}
	case *mast.MentionNode:
		if len(node.Source) > 0 {
			buf.Write(node.Source)
		} else {
			buf.WriteByte('@')
			buf.Write(node.Username)
		}
	case *mast.InlineMathNode:
		buf.Write(node.Source)
	case *mast.GFMEmailNode:
		buf.Write(node.Address)
	default:
		for child := n.FirstChild(); child != nil; child = child.NextSibling() {
			extractTextFromNode(child, source, buf)
		}
	}
}

// ExtractProperties computes boolean properties about the content.
func (s *service) ExtractProperties(content []byte) (*storepb.MemoPayload_Property, error) {
	root, err := s.parse(content)
	if err != nil {
		return nil, err
	}

	prop := &storepb.MemoPayload_Property{}
	firstBlockChecked := false

	err = gast.Walk(root, func(n gast.Node, entering bool) (gast.WalkStatus, error) {
		if !entering {
			return gast.WalkContinue, nil
		}

		// Check if the first block-level child of the document is an H1 heading.
		if !firstBlockChecked && n.Parent() != nil && n.Parent().Kind() == gast.KindDocument {
			firstBlockChecked = true
			if heading, ok := n.(*gast.Heading); ok && heading.Level == 1 {
				prop.Title = extractHeadingText(n, content)
			}
		}

		switch n.Kind() {
		case gast.KindLink, gast.KindAutoLink, mast.KindGFMEmail:
			prop.HasLink = true

		case gast.KindCodeBlock, gast.KindFencedCodeBlock, gast.KindCodeSpan:
			prop.HasCode = true

		case gast.KindImage:
			prop.HasInlineImage = true

		case east.KindTaskCheckBox:
			prop.HasTaskList = true
			if checkBox, ok := n.(*east.TaskCheckBox); ok {
				if !checkBox.IsChecked {
					prop.HasIncompleteTasks = true
				}
			}
		default:
			// No special handling for other node types
		}

		return gast.WalkContinue, nil
	})

	if err != nil {
		return nil, err
	}

	return prop, nil
}

// RenderMarkdown renders goldmark AST back to markdown text.
func (s *service) RenderMarkdown(content []byte) (string, error) {
	root, err := s.parse(content)
	if err != nil {
		return "", err
	}

	mdRenderer := renderer.NewMarkdownRenderer()
	return mdRenderer.Render(root, content), nil
}

// GenerateSnippet creates a plain text summary, separating nonempty blocks with a space.
func (s *service) GenerateSnippet(content []byte, maxLength int) (string, error) {
	root, err := s.parse(content)
	if err != nil {
		return "", err
	}

	var buf strings.Builder
	var runeCount int
	var pendingSpace bool
	// The first line of a GitHub alert, such as "[!NOTE]", which renders as the callout's title.
	var alertMarker text.Segment

	// Line breaks and block boundaries share one separator. Count it only
	// when text follows so empty blocks never use up the snippet limit.
	writePendingSpace := func() {
		if pendingSpace {
			buf.WriteByte(' ')
			runeCount++
			pendingSpace = false
		}
	}
	writeBytes := func(b []byte) {
		if len(b) == 0 {
			return
		}
		writePendingSpace()
		buf.Write(b)
		runeCount += utf8.RuneCount(b)
	}
	writeByte := func(c byte) {
		writePendingSpace()
		buf.WriteByte(c)
		runeCount++
	}

	err = gast.Walk(root, func(n gast.Node, entering bool) (gast.WalkStatus, error) {
		if entering {
			// Skip code blocks entirely (but keep inline code spans for snippet text)
			switch n.Kind() {
			case gast.KindCodeBlock, gast.KindFencedCodeBlock:
				return gast.WalkSkipChildren, nil
			case gast.KindBlockquote:
				if marker, ok := alertMarkerLine(n, content); ok {
					alertMarker = marker
				}
			default:
				// Continue walking for other node types
			}
		} else {
			switch n.Kind() {
			case gast.KindParagraph, gast.KindTextBlock, gast.KindHeading, gast.KindListItem, east.KindTableCell, east.KindTableRow, east.KindTableHeader, mast.KindBlockMath:
				pendingSpace = buf.Len() > 0
			default:
				// Not a block element
			}
			return gast.WalkContinue, nil
		}

		// Extract text from various node types
		skipChildren := false
		switch node := n.(type) {
		case *gast.Text:
			segment := node.Segment
			if alertMarker.Len() > 0 && segment.Start >= alertMarker.Start && segment.Stop <= alertMarker.Stop {
				return gast.WalkContinue, nil
			}
			value := textValue(node, content)
			if len(value) > 0 && (value[0] == ' ' || value[0] == '\t') {
				pendingSpace = false // the text after a <br> brings its own separator
			}
			writeBytes(value)
			if node.SoftLineBreak() || node.HardLineBreak() {
				pendingSpace = buf.Len() > 0
			}
		case *gast.CodeSpan:
			writeBytes(codeSpanText(node, content))
			skipChildren = true
		case *gast.RawHTML:
			// An inline <br> renders as a line break.
			if isBRTag(node, content) && !strings.HasSuffix(buf.String(), " ") && !strings.HasSuffix(buf.String(), "\t") {
				pendingSpace = buf.Len() > 0
			}
		case *gast.AutoLink:
			writeBytes(node.Label(content))
			skipChildren = true
		case *mast.TagNode:
			if len(node.Source) > 0 {
				writeBytes(node.Source)
			} else {
				writeByte('#')
				writeBytes(node.Tag)
			}
		case *mast.MentionNode:
			if len(node.Source) > 0 {
				writeBytes(node.Source)
			} else {
				writeByte('@')
				writeBytes(node.Username)
			}
		case *mast.GFMEmailNode:
			writeBytes(node.Address)
		case *mast.InlineMathNode:
			writeBytes(node.Source)
		case *mast.BlockMathNode:
			// Treat CRLF as one line ending and lone CR or LF as one space each.
			src := bytes.TrimRight(node.Source, "\r\n")
			for len(src) > 0 && runeCount <= maxLength*2 {
				i := bytes.IndexAny(src, "\r\n")
				if i < 0 {
					writeBytes(src)
					break
				}
				writeBytes(src[:i])
				writeByte(' ')
				if src[i] == '\r' && i+1 < len(src) && src[i+1] == '\n' {
					i++
				}
				src = src[i+1:]
			}
			skipChildren = true
		default:
			// Ignore other node types.
		}

		// Stop walking if we've exceeded double the max length
		// (we'll truncate precisely later). Count runes, not bytes,
		// like truncateAtWord does, so multi-byte text isn't cut short.
		if runeCount > maxLength*2 {
			return gast.WalkStop, nil
		}
		if skipChildren {
			return gast.WalkSkipChildren, nil
		}

		return gast.WalkContinue, nil
	})

	if err != nil {
		return "", err
	}

	snippet := buf.String()

	// Truncate at word boundary if needed
	if len(snippet) > maxLength {
		snippet = truncateAtWord(snippet, maxLength)
	}

	return strings.TrimSpace(snippet), nil
}

var brTagPattern = regexp.MustCompile(`(?i)^<br[\s/>]`)

// isBRTag reports whether n is an inline <br> tag.
func isBRTag(n *gast.RawHTML, source []byte) bool {
	return brTagPattern.Match(n.Segments.Value(source))
}

var alertMarkerPattern = regexp.MustCompile(`(?i)^\[!(?:note|tip|important|warning|caution)\]\s*$`)

// alertMarkerLine returns the first line of a blockquote that is a GitHub alert,
// such as "> [!NOTE]": a known type, alone on the quote's first line.
func alertMarkerLine(quote gast.Node, source []byte) (text.Segment, bool) {
	paragraph, ok := quote.FirstChild().(*gast.Paragraph)
	if !ok || paragraph.Lines().Len() == 0 {
		return text.Segment{}, false
	}
	line := paragraph.Lines().At(0)
	if !alertMarkerPattern.Match(line.Value(source)) {
		return text.Segment{}, false
	}
	return line, true
}

// ValidateContent checks if the markdown content is valid.
func (s *service) ValidateContent(content []byte) error {
	// Try to parse the content
	_, err := s.parse(content)
	return err
}

// ExtractAll extracts tags, properties, and references in a single parse for efficiency.
func (s *service) ExtractAll(content []byte) (*ExtractedData, error) {
	root, err := s.parse(content)
	if err != nil {
		return nil, err
	}

	data := &ExtractedData{
		Tags:                        []string{},
		Mentions:                    []string{},
		ImageDestinations:           []string{},
		ManagedAttachmentReferences: []ManagedAttachmentReference{},
		Property:                    &storepb.MemoPayload_Property{},
	}

	firstBlockChecked := false
	// Single walk to collect all data
	err = gast.Walk(root, func(n gast.Node, entering bool) (gast.WalkStatus, error) {
		if !entering {
			return gast.WalkContinue, nil
		}

		if tagNode, ok := asMemoTagNode(n); ok {
			data.Tags = appendTagHierarchy(data.Tags, string(tagNode.Tag))
		}
		if mentionNode, ok := n.(*mast.MentionNode); ok {
			data.Mentions = append(data.Mentions, string(mentionNode.Username))
		}
		if imageNode, ok := n.(*gast.Image); ok {
			destination := string(imageNode.Destination)
			data.ImageDestinations = append(data.ImageDestinations, destination)
			uid, managed, valid := ParseManagedAttachmentImageURL(destination)
			if managed && !valid {
				data.InvalidManagedAttachmentReferences = append(data.InvalidManagedAttachmentReferences, string(imageNode.Destination))
			} else if managed {
				data.ManagedAttachmentReferences = append(data.ManagedAttachmentReferences, ManagedAttachmentReference{UID: uid})
			}
		}
		if raw, ok := extractRawHTML(n, content); ok {
			if strings.Contains(raw, "/file/attachments/") {
				// Managed attachment URLs are deliberately supported only through
				// Markdown image nodes. Raw HTML would require a second, security-
				// sensitive HTML parser to enforce equivalent URL rules.
				data.InvalidManagedAttachmentReferences = append(data.InvalidManagedAttachmentReferences, raw)
			}
		}

		// Check if the first block-level child of the document is an H1 heading.
		if !firstBlockChecked && n.Parent() != nil && n.Parent().Kind() == gast.KindDocument {
			firstBlockChecked = true
			if heading, ok := n.(*gast.Heading); ok && heading.Level == 1 {
				data.Property.Title = extractHeadingText(n, content)
			}
		}

		// Extract properties based on node kind
		switch n.Kind() {
		case gast.KindLink, gast.KindAutoLink, mast.KindGFMEmail:
			data.Property.HasLink = true

		case gast.KindCodeBlock, gast.KindFencedCodeBlock, gast.KindCodeSpan:
			data.Property.HasCode = true

		case gast.KindImage:
			data.Property.HasInlineImage = true

		case east.KindTaskCheckBox:
			data.Property.HasTaskList = true
			if checkBox, ok := n.(*east.TaskCheckBox); ok {
				if !checkBox.IsChecked {
					data.Property.HasIncompleteTasks = true
				}
			}
		default:
			// No special handling for other node types
		}

		return gast.WalkContinue, nil
	})

	if err != nil {
		return nil, err
	}

	// Deduplicate tags while preserving original case
	data.Tags = uniquePreserveCase(data.Tags)
	data.Mentions = uniquePreserveCase(data.Mentions)
	data.ManagedAttachmentReferences = uniqueManagedAttachmentReferences(data.ManagedAttachmentReferences)
	data.InvalidManagedAttachmentReferences = uniquePreserveCase(data.InvalidManagedAttachmentReferences)

	return data, nil
}

func extractRawHTML(node gast.Node, source []byte) (string, bool) {
	switch node := node.(type) {
	case *gast.RawHTML:
		return string(node.Segments.Value(source)), true
	case *gast.HTMLBlock:
		raw := append([]byte(nil), node.Lines().Value(source)...)
		if node.HasClosure() {
			raw = append(raw, node.ClosureLine.Value(source)...)
		}
		return string(raw), true
	default:
		return "", false
	}
}

// ParseManagedAttachmentImageURL parses a same-origin relative managed image URL.
// Absolute URL origin matching is intentionally left to callers that know the
// configured instance URL.
func ParseManagedAttachmentImageURL(raw string) (uid string, managed, valid bool) {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.IsAbs() || parsed.Host != "" {
		return "", false, false
	}
	if !strings.HasPrefix(parsed.Path, "/file/attachments/") {
		return "", false, false
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" || parsed.RawPath != "" || strings.Contains(parsed.EscapedPath(), "%") {
		return "", true, false
	}

	parts := strings.Split(strings.TrimPrefix(parsed.Path, "/file/attachments/"), "/")
	if (len(parts) != 1 && len(parts) != 2) || !identifier.UIDMatcher.MatchString(parts[0]) {
		return "", true, false
	}
	if len(parts) == 2 && parts[1] == "" {
		return "", true, false
	}
	return parts[0], true, true
}

func uniqueManagedAttachmentReferences(references []ManagedAttachmentReference) []ManagedAttachmentReference {
	seen := make(map[string]struct{}, len(references))
	result := make([]ManagedAttachmentReference, 0, len(references))
	for _, reference := range references {
		if _, ok := seen[reference.UID]; ok {
			continue
		}
		seen[reference.UID] = struct{}{}
		result = append(result, reference)
	}
	return result
}

// RenameTag renames all occurrences of oldTag to newTag in content.
func (s *service) RenameTag(content []byte, oldTag, newTag string) (string, error) {
	root, err := s.parse(content)
	if err != nil {
		return "", err
	}

	type sourceRange struct {
		start int
		end   int
	}
	var ranges []sourceRange
	err = gast.Walk(root, func(n gast.Node, entering bool) (gast.WalkStatus, error) {
		if !entering {
			return gast.WalkContinue, nil
		}

		if tagNode, ok := asMemoTagNode(n); ok {
			if string(tagNode.Tag) == oldTag && len(tagNode.Source) > 0 {
				ranges = append(ranges, sourceRange{start: tagNode.Pos(), end: tagNode.Pos() + len(tagNode.Source)})
			}
		}

		return gast.WalkContinue, nil
	})

	if err != nil {
		return "", err
	}

	slices.SortFunc(ranges, func(left, right sourceRange) int { return cmp.Compare(left.start, right.start) })
	var output bytes.Buffer
	output.Grow(len(content))
	cursor := 0
	for _, sourceRange := range ranges {
		output.Write(content[cursor:sourceRange.start])
		output.WriteByte('#')
		output.WriteString(newTag)
		cursor = sourceRange.end
	}
	output.Write(content[cursor:])
	return output.String(), nil
}

// ReplaceImageDestinations returns content with the destination of every image,
// inline or in the link reference definition it uses, passed through replace.
// Everything else in content, including the same URL in a link, text or code, is
// left as it is. A link that shares its definition with an image follows it. A
// destination that is empty or only ">" is skipped: it cannot be told from the
// block quote markers before it.
func (s *service) ReplaceImageDestinations(content []byte, replace func(destination string) string) (string, error) {
	root, err := s.parse(content)
	if err != nil {
		return "", err
	}

	type sourceRange struct {
		start int
		end   int
	}
	var ranges []sourceRange
	definitions := make(map[string][]sourceRange)
	imageLabels := make(map[string]struct{})
	// The AST holds a destination without its position, but only spaces, a "<" and
	// block quote markers can precede it after the "](" or "]:" at closing.
	find := func(closing int, destination []byte) []sourceRange {
		start := min(closing+2, len(content))
		offset := bytes.Index(content[start:], destination)
		if len(bytes.Trim(destination, ">")) == 0 || offset < 0 {
			return nil
		}
		return []sourceRange{{start: start + offset, end: start + offset + len(destination)}}
	}
	err = gast.Walk(root, func(n gast.Node, entering bool) (gast.WalkStatus, error) {
		if !entering {
			return gast.WalkContinue, nil
		}
		switch node := n.(type) {
		case *gast.LinkReferenceDefinition:
			// A label ends at the first bracket that is not escaped.
			labelEnd := node.Pos()
			for labelEnd < len(content) && content[labelEnd] != ']' {
				if content[labelEnd] == '\\' {
					labelEnd++
				}
				labelEnd++
			}
			label := util.ToLinkReference(node.Label)
			definitions[label] = append(definitions[label], find(labelEnd, node.Destination)...)
		case *gast.Image:
			if node.Reference != nil {
				imageLabels[util.ToLinkReference(node.Reference.Value)] = struct{}{}
			} else if end, ok := mparser.ImageDescriptionEnd(node); ok {
				ranges = append(ranges, find(end, node.Destination)...)
			}
		default:
		}
		return gast.WalkContinue, nil
	})
	if err != nil {
		return "", err
	}

	for label := range imageLabels {
		ranges = append(ranges, definitions[label]...)
	}
	// Definitions are not in source order.
	slices.SortFunc(ranges, func(left, right sourceRange) int { return cmp.Compare(left.start, right.start) })
	var output bytes.Buffer
	output.Grow(len(content))
	written := 0
	for _, sourceRange := range ranges {
		output.Write(content[written:sourceRange.start])
		output.WriteString(replace(string(content[sourceRange.start:sourceRange.end])))
		written = sourceRange.end
	}
	output.Write(content[written:])
	return output.String(), nil
}

// uniquePreserveCase returns unique strings from input while preserving case.
func uniquePreserveCase(strs []string) []string {
	seen := make(map[string]struct{})
	var result []string

	for _, s := range strs {
		if _, exists := seen[s]; !exists {
			seen[s] = struct{}{}
			result = append(result, s)
		}
	}

	return result
}

// truncateAtWord cuts at the last word boundary at or before maxLength and marks the cut
// with an ellipsis. A boundary in the first half of the limit is ignored, because text without
// spaces, such as Chinese or a long URL, would lose nearly everything after it. maxLength is treated
// as a rune (character) count to properly handle UTF-8 multi-byte characters; the ellipsis is not
// counted.
func truncateAtWord(s string, maxLength int) string {
	// Convert to runes to properly handle multi-byte UTF-8 characters
	runes := []rune(s)
	if len(runes) <= maxLength {
		return s
	}

	// Find last space to avoid cutting in the middle of a word
	cut := maxLength
	for i := maxLength; i > 0 && i*2 >= maxLength; i-- {
		if strings.ContainsRune(" \t\n\r", runes[i]) {
			cut = i
			break
		}
	}

	return strings.TrimRight(string(runes[:cut]), " \t\n\r") + "…"
}
