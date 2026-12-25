package extensions

import (
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/renderer"
	"github.com/yuin/goldmark/util"

	mast "github.com/usememos/memos/markdown/ast"
	mparser "github.com/usememos/memos/markdown/parser"
)

type highlightExtension struct{}

// HighlightExtension adds the editor's inline highlight syntax.
var HighlightExtension = &highlightExtension{}

func (e *highlightExtension) Extend(md goldmark.Markdown) {
	md.Parser().AddOptions(parser.WithInlineParsers(util.Prioritized(mparser.NewHighlightParser(), 500)))
	md.Renderer().AddOptions(renderer.WithNodeRenderers(util.Prioritized(e, 500)))
}

func (*highlightExtension) RegisterFuncs(reg renderer.NodeRendererFuncRegisterer) {
	reg.Register(mast.KindHighlight, func(w util.BufWriter, _ []byte, _ ast.Node, entering bool) (ast.WalkStatus, error) {
		if entering {
			_, _ = w.WriteString("<mark>")
		} else {
			_, _ = w.WriteString("</mark>")
		}
		return ast.WalkContinue, nil
	})
}
