package ast

import gast "github.com/yuin/goldmark/ast"

// HighlightNode holds the inline content between two pairs of equals signs.
type HighlightNode struct {
	gast.BaseInline
}

// KindHighlight is the NodeKind for HighlightNode.
var KindHighlight = gast.NewNodeKind("Highlight")

// Kind returns KindHighlight.
func (*HighlightNode) Kind() gast.NodeKind {
	return KindHighlight
}

// Dump implements Node.Dump for debugging.
func (n *HighlightNode) Dump(source []byte, level int) {
	gast.DumpHelper(n, source, level, nil, nil)
}
