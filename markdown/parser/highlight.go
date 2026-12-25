package parser

import (
	"unicode"
	"unicode/utf8"

	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"

	mast "github.com/usememos/memos/markdown/ast"
)

type highlightParser struct{}

// NewHighlightParser parses the editor's ==text== mark on Goldmark's delimiter stack.
func NewHighlightParser() parser.InlineParser {
	return highlightParser{}
}

func (highlightParser) Trigger() []byte { return []byte{'='} }

func (p highlightParser) Parse(_ ast.Node, reader text.Reader, pc parser.Context) ast.Node {
	line, segment := reader.PeekLine()
	if len(line) < 2 || line[1] != '=' || (len(line) > 2 && line[2] == '=') || hasUnescapedPrecedingDelimiter(reader, '=') {
		return nil
	}

	before, after := reader.PrecendingCharacter(), '\n'
	if len(line) > 2 {
		after, _ = utf8.DecodeRune(line[2:])
	}
	open, close := highlightFlanks(after, before), highlightFlanks(before, after)
	if !open && !close {
		return nil
	}
	d := parser.NewDelimiter(open, close, 2, '=', p)
	d.Segment = segment.WithStop(segment.Start + 2)
	reader.Advance(2)
	pc.PushDelimiter(d)
	return d
}

func (highlightParser) IsDelimiter(c byte) bool { return c == '=' }

func (highlightParser) CanOpenCloser(_, closer *parser.Delimiter) bool { return closer.Char == '=' }

func (highlightParser) OnMatch(_ int) ast.Node { return &mast.HighlightNode{} }

// The editor uses CommonMark flanking, with an extra boundary for punctuation
// next to CJK letters, as in 这是==「重点」==的.
func highlightFlanks(inside, outside rune) bool {
	if markdownSpace(inside) {
		return false
	}
	return !util.IsPunctRune(inside) || markdownSpace(outside) || util.IsPunctRune(outside) || isCJKLetter(outside)
}

func markdownSpace(r rune) bool {
	return r == '\t' || r == '\n' || r == '\f' || r == '\r' || unicode.Is(unicode.Zs, r)
}

func isCJKLetter(r rune) bool {
	// Include the shared letters in the editor's Script_Extensions sets, such as ー.
	return unicode.IsLetter(r) && (unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul) ||
		r == '〆' || r >= '〱' && r <= '〵' || r == '〼' || r == 'ー' || r == 'ｰ' || r == 'ﾞ' || r == 'ﾟ')
}
