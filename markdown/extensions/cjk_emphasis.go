package extensions

import (
	"unicode"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	east "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

// CJKEmphasisExtension replaces goldmark's emphasis and strikethrough
// delimiter parsers with ones that also count CJK characters as punctuation
// for delimiter flanking. Without it, "**前沿。**这种" stays literal: the
// closing delimiter follows punctuation and precedes a CJK letter, so under
// the CommonMark flanking rules it can open emphasis but not close it, and
// CJK text has no spaces to break the tie. This matches the web editor and
// the approach remark-cjk-friendly takes in the micromark ecosystem.
var CJKEmphasisExtension = &cjkEmphasisExtension{}

type cjkEmphasisExtension struct{}

func (*cjkEmphasisExtension) Extend(m goldmark.Markdown) {
	// Just ahead of goldmark's emphasis (500) and strikethrough (500)
	// parsers, which then never see these triggers.
	m.Parser().AddOptions(parser.WithInlineParsers(
		util.Prioritized(&cjkDelimiterParser{processor: emphasisProcessor{}}, 499),
		util.Prioritized(&cjkDelimiterParser{processor: strikethroughProcessor{}}, 499),
	))
}

type emphasisProcessor struct{}

func (emphasisProcessor) IsDelimiter(b byte) bool { return b == '*' || b == '_' }
func (emphasisProcessor) CanOpenCloser(opener, closer *parser.Delimiter) bool {
	return opener.Char == closer.Char
}
func (emphasisProcessor) OnMatch(consumes int) ast.Node { return ast.NewEmphasis(consumes) }

type strikethroughProcessor struct{}

func (strikethroughProcessor) IsDelimiter(b byte) bool { return b == '~' }
func (strikethroughProcessor) CanOpenCloser(opener, closer *parser.Delimiter) bool {
	return opener.Char == closer.Char
}
func (strikethroughProcessor) OnMatch(int) ast.Node { return east.NewStrikethrough() }

type cjkDelimiterParser struct {
	processor parser.DelimiterProcessor
}

func (s *cjkDelimiterParser) Trigger() []byte {
	if _, ok := s.processor.(strikethroughProcessor); ok {
		return []byte{'~'}
	}
	return []byte{'*', '_'}
}

func (s *cjkDelimiterParser) Parse(_ ast.Node, block text.Reader, pc parser.Context) ast.Node {
	before := block.PrecendingCharacter()
	line, segment := block.PeekLine()
	node := scanDelimiter(line, before, s.processor)
	if node == nil {
		return nil
	}
	if _, ok := s.processor.(strikethroughProcessor); ok && (node.OriginalLength > 2 || before == '~') {
		return nil
	}
	node.Segment = segment.WithStop(segment.Start + node.OriginalLength)
	block.Advance(node.OriginalLength)
	pc.PushDelimiter(node)
	return node
}

// scanDelimiter mirrors goldmark's parser.ScanDelimiter, with CJK characters
// counted as punctuation when deciding whether a delimiter run is left- or
// right-flanking.
func scanDelimiter(line []byte, before rune, processor parser.DelimiterProcessor) *parser.Delimiter {
	if len(line) == 0 || !processor.IsDelimiter(line[0]) {
		return nil
	}
	c := line[0]
	j := 0
	for ; j < len(line) && c == line[j]; j++ {
	}
	after := rune(' ')
	if j != len(line) {
		after = util.ToRune(line, j)
	}

	beforeIsPunctuation := isPunctuation(before)
	beforeIsWhitespace := util.IsSpaceRune(before)
	afterIsPunctuation := isPunctuation(after)
	afterIsWhitespace := util.IsSpaceRune(after)

	isLeft := !afterIsWhitespace &&
		(!afterIsPunctuation || beforeIsWhitespace || beforeIsPunctuation)
	isRight := !beforeIsWhitespace &&
		(!beforeIsPunctuation || afterIsWhitespace || afterIsPunctuation)

	var canOpen, canClose bool
	if c == '_' {
		canOpen = isLeft && (!isRight || beforeIsPunctuation)
		canClose = isRight && (!isLeft || afterIsPunctuation)
	} else {
		canOpen = isLeft
		canClose = isRight
	}
	return parser.NewDelimiter(canOpen, canClose, j, c, processor)
}

func isPunctuation(r rune) bool {
	return util.IsPunctRune(r) ||
		unicode.Is(unicode.Han, r) ||
		unicode.Is(unicode.Hiragana, r) ||
		unicode.Is(unicode.Katakana, r) ||
		unicode.Is(unicode.Hangul, r) ||
		unicode.Is(unicode.Bopomofo, r)
}
