package renderer

import (
	"bytes"
	"fmt"
	"strings"

	gast "github.com/yuin/goldmark/ast"
	east "github.com/yuin/goldmark/extension/ast"
	gutil "github.com/yuin/goldmark/util"

	mast "github.com/usememos/memos/markdown/ast"
)

// MarkdownRenderer renders goldmark AST back to markdown text.
type MarkdownRenderer struct {
	buf          *bytes.Buffer
	listCounters map[*gast.List]int
}

// NewMarkdownRenderer creates a new markdown renderer.
func NewMarkdownRenderer() *MarkdownRenderer {
	return &MarkdownRenderer{
		buf: &bytes.Buffer{},
	}
}

// Render renders the AST node to markdown and returns the result.
func (r *MarkdownRenderer) Render(node gast.Node, source []byte) string {
	r.buf.Reset()
	r.listCounters = nil
	r.renderNode(node, source, 0)
	return r.buf.String()
}

// renderCodeSpan renders a CommonMark code span using the shortest backtick
// fence that does not appear as an exact run length in content, normalizing
// internal line endings to spaces (per CommonMark section 6.1) so multiline
// spans cannot be re-parsed as fenced code blocks, and adding single-space
// padding when required to preserve boundary backticks or outer spaces.
func (r *MarkdownRenderer) renderCodeSpan(node *gast.CodeSpan, source []byte, depth int) {
	tempBuf := &bytes.Buffer{}
	tempRenderer := &MarkdownRenderer{buf: tempBuf}
	tempRenderer.renderChildren(node, source, depth)
	content := normalizeCodeSpanLineEndings(tempBuf.String())

	usedRuns := make(map[int]struct{})
	run := 0
	for i := 0; i < len(content); i++ {
		if content[i] == '`' {
			run++
		} else if run > 0 {
			usedRuns[run] = struct{}{}
			run = 0
		}
	}
	if run > 0 {
		usedRuns[run] = struct{}{}
	}
	fenceLen := 1
	for _, exists := usedRuns[fenceLen]; exists; _, exists = usedRuns[fenceLen] {
		fenceLen++
	}
	delimiter := strings.Repeat("`", fenceLen)

	needsPadding := len(content) > 0 && (content[0] == '`' || content[len(content)-1] == '`' ||
		(content[0] == ' ' && content[len(content)-1] == ' ' && !isBlankCodeSpanContent(content)))

	r.buf.WriteString(delimiter)
	if needsPadding {
		r.buf.WriteByte(' ')
	}
	r.buf.WriteString(content)
	if needsPadding {
		r.buf.WriteByte(' ')
	}
	r.buf.WriteString(delimiter)
}

func normalizeCodeSpanLineEndings(s string) string {
	if !strings.ContainsAny(s, "\r\n") {
		return s
	}
	s = strings.ReplaceAll(s, "\r\n", " ")
	s = strings.ReplaceAll(s, "\r", " ")
	return strings.ReplaceAll(s, "\n", " ")
}

func isBlankCodeSpanContent(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] != ' ' && s[i] != '\t' && s[i] != '\n' && s[i] != '\r' {
			return false
		}
	}
	return true
}

// renderNode renders a single node and its children.
func (r *MarkdownRenderer) renderNode(node gast.Node, source []byte, depth int) {
	switch n := node.(type) {
	case *gast.Document:
		r.renderChildren(n, source, depth)

	case *gast.Paragraph:
		r.renderChildren(n, source, depth)
		if node.NextSibling() != nil {
			separator := "\n\n"
			if _, nextIsList := node.NextSibling().(*gast.List); nextIsList {
				if item, ok := node.Parent().(*gast.ListItem); ok {
					if list, ok := item.Parent().(*gast.List); ok && list.IsTight {
						separator = "\n"
					}
				}
			}
			r.buf.WriteString(separator)
		}

	case *gast.Text:
		// Text nodes store their content as segments in the source
		segment := n.Segment
		r.buf.Write(segment.Value(source))
		if n.SoftLineBreak() {
			r.buf.WriteByte('\n')
		} else if n.HardLineBreak() {
			r.buf.WriteString("  \n")
		}

	case *gast.CodeSpan:
		r.renderCodeSpan(n, source, depth)

	case *gast.Emphasis:
		symbol := "*"
		if n.Level == 2 {
			symbol = "**"
		}
		r.buf.WriteString(symbol)
		r.renderChildren(n, source, depth)
		r.buf.WriteString(symbol)

	case *gast.Link:
		r.buf.WriteString("[")
		r.renderChildren(n, source, depth)
		r.buf.WriteString("](")
		r.renderLinkTarget(n.Destination, n.Title)
		r.buf.WriteString(")")

	case *gast.AutoLink:
		if start, end, ok := autoLinkLabelRange(n, source); ok {
			if start > 0 && end < len(source) && source[start-1] == '<' && source[end] == '>' {
				r.buf.Write(source[start-1 : end+1])
			} else {
				r.buf.Write(source[start:end])
			}
			break
		}
		url := n.URL(source)
		if n.AutoLinkType == gast.AutoLinkEmail {
			r.buf.WriteByte('<')
			r.buf.Write(url)
			r.buf.WriteByte('>')
		} else {
			r.buf.Write(url)
		}

	case *gast.Image:
		r.buf.WriteString("![")
		r.renderChildren(n, source, depth)
		r.buf.WriteString("](")
		r.renderLinkTarget(n.Destination, n.Title)
		r.buf.WriteString(")")

	case *gast.Heading:
		r.buf.WriteString(strings.Repeat("#", n.Level))
		r.buf.WriteByte(' ')
		r.renderChildren(n, source, depth)
		if node.NextSibling() != nil {
			r.buf.WriteString("\n\n")
		}

	case *gast.CodeBlock, *gast.FencedCodeBlock:
		r.renderCodeBlock(n, source)

	case *gast.Blockquote:
		// Render each child line with "> " prefix
		r.renderBlockquote(n, source, depth)
		if node.NextSibling() != nil {
			r.buf.WriteString("\n\n")
		}

	case *gast.List:
		if node.PreviousSibling() != nil && !bytes.HasSuffix(r.buf.Bytes(), []byte{'\n'}) {
			r.buf.WriteByte('\n')
		}
		r.renderChildren(n, source, depth)
		if node.NextSibling() != nil {
			r.buf.WriteString("\n\n")
		}

	case *gast.ListItem:
		r.renderListItem(n, source, depth)

	case *gast.ThematicBreak:
		r.buf.WriteString("---")
		if node.NextSibling() != nil {
			r.buf.WriteString("\n\n")
		}

	case *east.Strikethrough:
		r.buf.WriteString("~~")
		r.renderChildren(n, source, depth)
		r.buf.WriteString("~~")

	case *mast.HighlightNode:
		r.buf.WriteString("==")
		r.renderChildren(n, source, depth)
		r.buf.WriteString("==")

	case *east.TaskCheckBox:
		if n.IsChecked {
			r.buf.WriteString("[x] ")
		} else {
			r.buf.WriteString("[ ] ")
		}

	case *east.Table:
		r.renderTable(n, source)
		if node.NextSibling() != nil {
			r.buf.WriteString("\n\n")
		}

	// Custom Memos nodes
	case *mast.TagNode:
		if len(n.Source) > 0 {
			r.buf.Write(n.Source)
		} else {
			r.buf.WriteByte('#')
			r.buf.Write(n.Tag)
		}

	case *mast.GFMEmailNode:
		r.buf.Write(n.Source)

	case *mast.InlineMathNode:
		r.buf.Write(n.Source)

	case *mast.BlockMathNode:
		r.buf.Write(n.Source)
		if node.NextSibling() != nil {
			if !bytes.HasSuffix(n.Source, []byte{'\n'}) {
				r.buf.WriteByte('\n')
			}
			r.buf.WriteByte('\n')
		}

	case *mast.MentionNode:
		if len(n.Source) > 0 {
			r.buf.Write(n.Source)
		} else {
			r.buf.WriteByte('@')
			r.buf.Write(n.Username)
		}

	default:
		// For unknown nodes, try to render children
		r.renderChildren(n, source, depth)
	}
}

func autoLinkLabelRange(node *gast.AutoLink, source []byte) (int, int, bool) {
	label := node.Label(source)
	for _, start := range []int{node.Pos(), node.Pos() + 1} {
		if start >= 0 && start <= len(source)-len(label) && bytes.HasPrefix(source[start:], label) {
			return start, start + len(label), true
		}
	}
	return 0, 0, false
}

// renderLinkTarget writes a CommonMark inline link or image target (destination
// and optional title) so destinations with spaces, unbalanced parentheses, or
// empty destinations accompanied by a title, and titles containing unescaped
// double quotes, survive Markdown round-trips.
func (r *MarkdownRenderer) renderLinkTarget(destination, title []byte) {
	hasTitle := len(title) > 0
	r.writeLinkDestination(destination, hasTitle)
	if hasTitle {
		r.buf.WriteByte(' ')
		r.writeLinkTitle(title)
	}
}

func (r *MarkdownRenderer) writeLinkDestination(destination []byte, hasTitle bool) {
	if !needsAngleBracketDestination(destination, hasTitle) {
		r.buf.Write(destination)
		return
	}
	r.buf.WriteByte('<')
	for i := 0; i < len(destination); i++ {
		b := destination[i]
		if b == '\\' {
			if i+1 < len(destination) && gutil.IsPunct(destination[i+1]) {
				r.buf.WriteByte(b)
				r.buf.WriteByte(destination[i+1])
				i++
				continue
			}
			if i == len(destination)-1 {
				r.buf.WriteString(`\\`)
				continue
			}
		}
		if b == '<' || b == '>' {
			r.buf.WriteByte('\\')
		}
		r.buf.WriteByte(b)
	}
	r.buf.WriteByte('>')
}

func needsAngleBracketDestination(destination []byte, hasTitle bool) bool {
	if len(destination) == 0 {
		return hasTitle
	}
	if destination[0] == '<' {
		return true
	}
	parenDepth := 0
	for i := 0; i < len(destination); i++ {
		b := destination[i]
		if b == '\\' {
			if i+1 < len(destination) && gutil.IsPunct(destination[i+1]) {
				i++
				continue
			}
			if i == len(destination)-1 {
				return true
			}
		}
		if b <= 0x20 || b == 0x7f {
			return true
		}
		switch b {
		case '(':
			parenDepth++
		case ')':
			parenDepth--
			if parenDepth < 0 {
				return true
			}
		default:
		}
	}
	return parenDepth != 0
}

func (r *MarkdownRenderer) writeLinkTitle(title []byte) {
	r.buf.WriteByte('"')
	for i := 0; i < len(title); i++ {
		b := title[i]
		if b == '\\' {
			if i+1 < len(title) && gutil.IsPunct(title[i+1]) {
				r.buf.WriteByte(b)
				r.buf.WriteByte(title[i+1])
				i++
				continue
			}
			if i == len(title)-1 {
				r.buf.WriteString(`\\`)
				continue
			}
		}
		if b == '"' {
			r.buf.WriteByte('\\')
		}
		r.buf.WriteByte(b)
	}
	r.buf.WriteByte('"')
}

// renderChildren renders all children of a node.
func (r *MarkdownRenderer) renderChildren(node gast.Node, source []byte, depth int) {
	child := node.FirstChild()
	for child != nil {
		r.renderNode(child, source, depth+1)
		child = child.NextSibling()
	}
}

// renderCodeBlock renders a code block.
func (r *MarkdownRenderer) renderCodeBlock(node gast.Node, source []byte) {
	if fenced, ok := node.(*gast.FencedCodeBlock); ok {
		// A closing fence can contain as many backticks as the opening fence or more.
		lines := fenced.Lines()
		fenceLen := 3
		for i := 0; i < lines.Len(); i++ {
			line := lines.At(i)
			content := bytes.TrimSpace(line.Value(source))
			if len(content) >= fenceLen && len(bytes.TrimLeft(content, "`")) == 0 {
				fenceLen = len(content) + 1
			}
		}
		fence := strings.Repeat("`", fenceLen)
		r.buf.WriteString(fence)
		if lang := fenced.Language(source); len(lang) > 0 {
			r.buf.Write(lang)
		}
		r.buf.WriteByte('\n')

		// Write all lines
		for i := 0; i < lines.Len(); i++ {
			line := lines.At(i)
			r.buf.Write(line.Value(source))
		}

		r.buf.WriteString(fence)
		if node.NextSibling() != nil {
			r.buf.WriteString("\n\n")
		}
	} else if codeBlock, ok := node.(*gast.CodeBlock); ok {
		// Indented code block
		lines := codeBlock.Lines()
		for i := 0; i < lines.Len(); i++ {
			line := lines.At(i)
			r.buf.WriteString("    ")
			r.buf.Write(line.Value(source))
		}
		if node.NextSibling() != nil {
			r.buf.WriteString("\n\n")
		}
	}
}

// renderBlockquote renders a blockquote with "> " prefix.
func (r *MarkdownRenderer) renderBlockquote(node *gast.Blockquote, source []byte, depth int) {
	// Create a temporary buffer for the blockquote content
	tempBuf := &bytes.Buffer{}
	tempRenderer := &MarkdownRenderer{buf: tempBuf}
	tempRenderer.renderChildren(node, source, depth)

	// Add "> " prefix to each line
	content := tempBuf.String()
	lines := strings.Split(strings.TrimRight(content, "\n"), "\n")
	for i, line := range lines {
		r.buf.WriteString("> ")
		r.buf.WriteString(line)
		if i < len(lines)-1 {
			r.buf.WriteByte('\n')
		}
	}
}

// renderListItem renders a list item with proper indentation and markers.
func (r *MarkdownRenderer) renderListItem(node *gast.ListItem, source []byte, depth int) {
	parent := node.Parent()
	list, ok := parent.(*gast.List)
	if !ok {
		r.renderChildren(node, source, depth)
		return
	}

	// Document=0, List=1, ListItem=2 (no indent), nested ListItem=3+ (indent).
	prefix := ""
	if depth > 2 {
		prefix = strings.Repeat("  ", (depth-2)/2)
	}

	marker := "- "
	if list.IsOrdered() {
		if r.listCounters == nil {
			r.listCounters = make(map[*gast.List]int)
		}
		number, ok := r.listCounters[list]
		if !ok {
			number = list.Start
		}
		marker = fmt.Sprintf("%d. ", number)
		r.listCounters[list] = number + 1
	}

	contentBuffer := &bytes.Buffer{}
	contentRenderer := &MarkdownRenderer{buf: contentBuffer}
	contentRenderer.renderChildren(node, source, depth)
	content := contentBuffer.String()
	contentLines := strings.Split(content, "\n")

	r.buf.WriteString(prefix)
	r.buf.WriteString(marker)
	r.buf.WriteString(contentLines[0])
	continuationIndent := strings.Repeat(" ", len(prefix)+len(marker))
	for index, line := range contentLines[1:] {
		r.buf.WriteByte('\n')
		if line != "" || index < len(contentLines)-2 {
			lineIndent := len(line) - len(strings.TrimLeft(line, " "))
			if lineIndent < len(continuationIndent) {
				r.buf.WriteString(continuationIndent[:len(continuationIndent)-lineIndent])
			}
			r.buf.WriteString(line)
		}
	}

	// Add newline if there's a next sibling
	if node.NextSibling() != nil && !strings.HasSuffix(content, "\n") {
		r.buf.WriteByte('\n')
	}
}

// renderTable renders a table in markdown format.
func (r *MarkdownRenderer) renderTable(table *east.Table, source []byte) {
	// This is a simplified table renderer
	// A full implementation would need to handle alignment, etc.
	r.renderChildren(table, source, 0)
}
