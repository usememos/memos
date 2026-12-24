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
// delimiter parsers with CJK-aware flanking. Without it, "**前沿。**这种"
// stays literal: the closing delimiter follows punctuation and precedes a
// CJK letter, so under the CommonMark flanking rules it can open emphasis
// but not close it, and CJK text has no spaces to break the tie. A CJK
// character counts as punctuation only when the character on the other
// side of the delimiter is punctuation; next to a letter it stays a
// letter, so mixed-script emphasis like "**中文**abc" and intraword
// underscores like "中_文_中" keep their original meaning. The promoted
// eligibility also must not trigger the rule of three: "**中文*。" already
// parsed as a literal "*" plus italic "中文", and making the single "*"
// able to open as well would reject that match. Match eligibility uses
// the promoted classification, the rule of three the original one. This
// matches the web editor.
var CJKEmphasisExtension = &cjkEmphasisExtension{}

type cjkEmphasisExtension struct{}

func (*cjkEmphasisExtension) Extend(m goldmark.Markdown) {
	// Just ahead of goldmark's emphasis (500) and strikethrough (500)
	// parsers, which then never see these triggers.
	m.Parser().AddOptions(parser.WithInlineParsers(
		util.Prioritized(&cjkDelimiterParser{}, 499),
		util.Prioritized(&cjkDelimiterParser{strikethrough: true}, 499),
	))
}

// delimiterProcessor is created per delimiter so it can carry that
// delimiter's original (pre-promotion) flanking eligibility.
type delimiterProcessor struct {
	strikethrough bool
	origCanOpen   bool
	origCanClose  bool

	// pendingCloser is set by CanOpenCloser when it temporarily
	// rewrites the closer's OriginalLength to keep the rule of three
	// from rejecting a match that only the promotion made look
	// ambiguous. goldmark calls CalcComsumption right after
	// CanOpenCloser and OnMatch right after a successful consumption,
	// which restores the original length.
	pendingCloser     *parser.Delimiter
	pendingOrigLength int
}

func (p *delimiterProcessor) IsDelimiter(b byte) bool {
	if p.strikethrough {
		return b == '~'
	}
	return b == '*' || b == '_'
}

func (p *delimiterProcessor) CanOpenCloser(opener, closer *parser.Delimiter) bool {
	if opener.Char != closer.Char {
		return false
	}
	origOpenerCanClose := opener.CanClose
	if op, ok := opener.Processor.(*delimiterProcessor); ok {
		origOpenerCanClose = op.origCanClose
	}
	origCloserCanOpen := closer.CanOpen
	if cp, ok := closer.Processor.(*delimiterProcessor); ok {
		origCloserCanOpen = cp.origCanOpen
	}
	// CalcComsumption rejects the match under the rule of three when
	// (opener.CanClose || closer.CanOpen) and the run lengths sum to a
	// multiple of three. If that condition holds only because of the
	// CJK promotion, the match already existed before it, so exempt
	// it by making the closer's original length a multiple of three
	// for the duration of the calculation.
	if (opener.CanClose || closer.CanOpen) &&
		!(origOpenerCanClose || origCloserCanOpen) &&
		(opener.OriginalLength+closer.OriginalLength)%3 == 0 &&
		closer.OriginalLength%3 != 0 {
		p.pendingCloser = closer
		p.pendingOrigLength = closer.OriginalLength
		closer.OriginalLength = 3
	}
	return true
}

func (p *delimiterProcessor) OnMatch(consumes int) ast.Node {
	if p.pendingCloser != nil {
		p.pendingCloser.OriginalLength = p.pendingOrigLength
		p.pendingCloser = nil
	}
	if p.strikethrough {
		return east.NewStrikethrough()
	}
	return ast.NewEmphasis(consumes)
}

type cjkDelimiterParser struct {
	strikethrough bool
}

func (s *cjkDelimiterParser) Trigger() []byte {
	if s.strikethrough {
		return []byte{'~'}
	}
	return []byte{'*', '_'}
}

func (s *cjkDelimiterParser) Parse(_ ast.Node, block text.Reader, pc parser.Context) ast.Node {
	before := block.PrecendingCharacter()
	line, segment := block.PeekLine()
	node := scanDelimiter(line, before, s.strikethrough)
	if node == nil {
		return nil
	}
	if s.strikethrough && (node.OriginalLength > 2 || before == '~') {
		return nil
	}
	node.Segment = segment.WithStop(segment.Start + node.OriginalLength)
	block.Advance(node.OriginalLength)
	pc.PushDelimiter(node)
	return node
}

// scanDelimiter mirrors goldmark's parser.ScanDelimiter, with the
// side-aware CJK punctuation classification described above. The
// processor records the eligibility the delimiter would have had
// without the promotion, for the rule of three.
func scanDelimiter(line []byte, before rune, strikethrough bool) *parser.Delimiter {
	processor := &delimiterProcessor{strikethrough: strikethrough}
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

	classify := func(beforeIsPunctuation, afterIsPunctuation bool) (canOpen, canClose bool) {
		beforeIsWhitespace := util.IsSpaceRune(before)
		afterIsWhitespace := util.IsSpaceRune(after)
		isLeft := !afterIsWhitespace &&
			(!afterIsPunctuation || beforeIsWhitespace || beforeIsPunctuation)
		isRight := !beforeIsWhitespace &&
			(!beforeIsPunctuation || afterIsWhitespace || afterIsPunctuation)
		if c == '_' {
			canOpen = isLeft && (!isRight || beforeIsPunctuation)
			canClose = isRight && (!isLeft || afterIsPunctuation)
		} else {
			canOpen = isLeft
			canClose = isRight
		}
		return canOpen, canClose
	}

	processor.origCanOpen, processor.origCanClose = classify(
		util.IsPunctRune(before), util.IsPunctRune(after))
	canOpen, canClose := classify(
		util.IsPunctRune(before) || (isCJKLetter(before) && util.IsPunctRune(after)),
		util.IsPunctRune(after) || (isCJKLetter(after) && util.IsPunctRune(before)))
	return parser.NewDelimiter(canOpen, canClose, j, c, processor)
}

// isCJKLetter mirrors the editor's classifier: a letter whose Unicode
// Script_Extensions include Han, Hiragana, Katakana, Hangul, or
// Bopomofo. Go's tables carry Script only, so the letters shared
// between scripts are listed explicitly: Bopomofo tone marks, the
// ideographic closing and masu marks, vertical kana repeat marks, the
// prolonged sound mark, and the halfwidth prolonged/voiced marks. The
// letter check keeps non-letters in those script tables (enclosed
// forms, ideographic zero) from promoting, as in the editor.
func isCJKLetter(r rune) bool {
	if !unicode.IsLetter(r) {
		return false
	}
	if unicode.Is(unicode.Han, r) ||
		unicode.Is(unicode.Hiragana, r) ||
		unicode.Is(unicode.Katakana, r) ||
		unicode.Is(unicode.Hangul, r) ||
		unicode.Is(unicode.Bopomofo, r) {
		return true
	}
	switch {
	case r == 0x02C7, // ˇ caron (Bopomofo tone)
		0x02C9 <= r && r <= 0x02CB, // ˉ ˊ ˋ (Bopomofo tones)
		r == 0x3006,                // 〆 ideographic closing mark
		0x3031 <= r && r <= 0x3035, // 〱-〵 vertical kana repeat marks
		r == 0x303C,                // 〼 masu mark
		r == 0x30FC,                // ー prolonged sound mark
		r == 0xFF70,                // ｰ halfwidth prolonged sound mark
		0xFF9E <= r && r <= 0xFF9F: // ﾞ ﾟ halfwidth voiced marks
		return true
	}
	return false
}
