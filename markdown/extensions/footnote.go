package extensions

import (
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
// Unlike extension.Footnote, it has no AST transformer, which would drop the
// definitions nothing refers to, and their tags and attachments with them.
var FootnoteExtension = &footnoteExtension{}

// Extend extends the goldmark parser with footnote support.
func (*footnoteExtension) Extend(m goldmark.Markdown) {
	m.Parser().AddOptions(
		parser.WithBlockParsers(
			util.Prioritized(footnoteBlockParser{extension.NewFootnoteBlockParser()}, 999),
		),
		parser.WithInlineParsers(
			util.Prioritized(extension.NewFootnoteParser(), 101),
		),
	)
}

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
	p.BlockParser.Close(node, reader, pc)
}
