package extensions

import (
	"bytes"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	east "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

type footnoteExtension struct{}

// FootnoteExtension is a goldmark extension for reading footnotes, as the web
// editor does; otherwise "[^1]: note" is a link reference definition.
//
// Unlike extension.Footnote, it keeps every definition where it was written:
// goldmark's AST transformer would drop the ones nothing refers to, and their
// tags and attachments with them.
var FootnoteExtension = &footnoteExtension{}

// Extend extends the goldmark parser with footnote support.
func (*footnoteExtension) Extend(m goldmark.Markdown) {
	m.Parser().AddOptions(
		parser.WithBlockParsers(
			util.Prioritized(footnoteBlockParser{extension.NewFootnoteBlockParser()}, 999),
		),
		parser.WithInlineParsers(
			util.Prioritized(footnoteReferenceParser{extension.NewFootnoteParser()}, 101),
		),
		parser.WithASTTransformers(
			util.Prioritized(footnoteOrderTransformer{}, 0),
		),
	)
}

type footnoteReferenceParser struct {
	parser.InlineParser
}

// Parse leaves "![^a](url)" and "![^a][ref]" to the image parser. Goldmark would
// read a footnote after "!" there, and the image's attachment would be missed.
func (p footnoteReferenceParser) Parse(parent ast.Node, block text.Reader, pc parser.Context) ast.Node {
	line, _ := block.PeekLine()
	if bytes.HasPrefix(line, []byte("![^")) {
		if end := closingBracket(line, 1); end >= 0 {
			rest := line[end+1:]
			if bytes.HasPrefix(rest, []byte("(")) || bytes.HasPrefix(rest, []byte("[")) && !bytes.HasPrefix(rest, []byte("[^")) {
				return nil
			}
		}
	}
	return p.InlineParser.Parse(parent, block, pc)
}

// closingBracket returns the index of the "]" matching the "[" at open, or -1.
func closingBracket(line []byte, open int) int {
	depth := 0
	for i := open; i < len(line); i++ {
		switch line[i] {
		case '\\':
			i++
		case '[':
			depth++
		case ']':
			depth--
			if depth == 0 {
				return i
			}
		}
	}
	return -1
}

var (
	footnotePlacesKey = parser.NewContextKey()
	kindFootnotePlace = ast.NewNodeKind("FootnotePlace")
)

// footnotePlace marks where a definition was written while goldmark holds the
// definition in its footnote list, which the inline parser looks labels up in.
type footnotePlace struct {
	ast.BaseBlock
	definition ast.Node
}

func (*footnotePlace) Kind() ast.NodeKind { return kindFootnotePlace }

func (n *footnotePlace) Dump(source []byte, level int) { ast.DumpHelper(n, source, level, nil, nil) }

type footnoteBlockParser struct {
	parser.BlockParser
}

// Close leaves a definition nested in another one where it is. Goldmark would
// move its footnote list and the outer definition into each other, dropping
// both from the document.
func (p footnoteBlockParser) Close(node ast.Node, reader text.Reader, pc parser.Context) {
	for parent := node.Parent(); parent != nil; parent = parent.Parent() {
		if parent.Kind() == east.KindFootnote {
			return
		}
	}
	place := &footnotePlace{definition: node}
	place.SetBlankPreviousLines(node.HasBlankPreviousLines())
	node.Parent().InsertAfter(node.Parent(), node, place)
	places, _ := pc.Get(footnotePlacesKey).([]*footnotePlace)
	pc.Set(footnotePlacesKey, append(places, place))
	p.BlockParser.Close(node, reader, pc)
}

// footnoteOrderTransformer moves the definitions back to where they were
// written, once the inline parser no longer needs the footnote list.
type footnoteOrderTransformer struct{}

func (footnoteOrderTransformer) Transform(_ *ast.Document, _ text.Reader, pc parser.Context) {
	places, _ := pc.Get(footnotePlacesKey).([]*footnotePlace)
	for _, place := range places {
		list := place.definition.Parent()
		place.Parent().ReplaceChild(place.Parent(), place, place.definition)
		if list.ChildCount() == 0 {
			list.Parent().RemoveChild(list.Parent(), list)
		}
	}
}
