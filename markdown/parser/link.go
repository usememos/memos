package parser

import (
	gast "github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
)

// imageDescriptionEnd names the node attribute that ImageDescriptionEnd reads.
// Renderers write only the HTML attributes they know, so it is never rendered.
var imageDescriptionEnd = []byte("memos-description-end")

type linkParser struct {
	parser.InlineParser
}

// NewLinkParser returns goldmark's link parser, extended to record where the
// description of each image ends. It takes the place of the default link
// parser: both cannot run, because each one consumes the opening brackets.
func NewLinkParser() parser.InlineParser {
	return &linkParser{InlineParser: parser.NewLinkParser()}
}

// Parse implements parser.InlineParser.
func (p *linkParser) Parse(parent gast.Node, block text.Reader, pc parser.Context) gast.Node {
	// An image is created at the bracket that closes its description.
	_, segment := block.PeekLine()
	node := p.InlineParser.Parse(parent, block, pc)
	if image, ok := node.(*gast.Image); ok {
		image.SetAttribute(imageDescriptionEnd, segment.Start)
	}
	return node
}

// CloseBlock implements parser.CloseBlocker.
func (p *linkParser) CloseBlock(parent gast.Node, block text.Reader, pc parser.Context) {
	if closer, ok := p.InlineParser.(parser.CloseBlocker); ok {
		closer.CloseBlock(parent, block, pc)
	}
}

// ImageDescriptionEnd returns the source position of the bracket that closes
// the description of an image parsed with NewLinkParser.
func ImageDescriptionEnd(image *gast.Image) (int, bool) {
	value, _ := image.Attribute(imageDescriptionEnd)
	end, ok := value.(int)
	return end, ok
}
