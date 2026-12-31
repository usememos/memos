package parser

import (
	"unicode"
	"unicode/utf8"

	"github.com/yuin/goldmark/util"

	"github.com/usememos/memos/internal/identifier"
)

// MentionMatch is one username reference in an eligible literal-source run.
type MentionMatch struct {
	// Start is the byte offset of the @ introducer within the source run.
	Start int
	// End is the exclusive byte offset of the recognized source spelling.
	End int
	// Username is the exact username without the @ introducer.
	Username []byte
}

// accentedLatin holds the Latin letters with accents and the combining accents.
// It has the same characters as the mention grammar of the web editor.
var accentedLatin = &unicode.RangeTable{
	R16: []unicode.Range16{
		{Lo: 0x00c0, Hi: 0x00d6, Stride: 1},
		{Lo: 0x00d8, Hi: 0x00f6, Stride: 1},
		{Lo: 0x00f8, Hi: 0x024f, Stride: 1},
		{Lo: 0x0253, Hi: 0x0254, Stride: 1},
		{Lo: 0x0256, Hi: 0x0257, Stride: 1},
		{Lo: 0x0259, Hi: 0x025b, Stride: 2},
		{Lo: 0x0263, Hi: 0x0268, Stride: 5},
		{Lo: 0x026f, Hi: 0x0272, Stride: 3},
		{Lo: 0x0289, Hi: 0x028b, Stride: 2},
		{Lo: 0x02bb, Hi: 0x02bb, Stride: 1},
		{Lo: 0x0300, Hi: 0x036f, Stride: 1},
		{Lo: 0x1e00, Hi: 0x1eff, Stride: 1},
	},
	LatinOffset: 2,
}

// hasMentionRightBoundary reports whether a username may end at pos. A name that
// runs into an accented letter is not a username: "@josé" does not mention "jos".
func hasMentionRightBoundary(source []byte, pos int) bool {
	next, _ := utf8.DecodeRune(source[pos:])
	return !unicode.Is(accentedLatin, next)
}

func hasMentionLeftBoundary(source []byte, pos int, runHasLeftBoundary bool) bool {
	if pos == 0 {
		return runHasLeftBoundary
	}
	return !identifier.IsUsernameCharacter(source[pos-1])
}

// FindMentionMatches enumerates username references in one eligible literal-source run.
// Markdown structure and GFM email precedence must be resolved before calling it.
func FindMentionMatches(source []byte, runHasLeftBoundary bool) []MentionMatch {
	var matches []MentionMatch
	for pos := 0; pos < len(source); {
		if source[pos] == '\\' && pos+1 < len(source) && util.IsPunct(source[pos+1]) {
			pos += 2
			continue
		}
		if source[pos] != '@' || !hasMentionLeftBoundary(source, pos, runHasLeftBoundary) {
			pos++
			continue
		}

		end := pos + 1
		for end < len(source) && identifier.IsUsernameCharacter(source[end]) {
			end++
		}
		username := source[pos+1 : end]
		if identifier.IsValidUsername(string(username)) && hasMentionRightBoundary(source, end) {
			matches = append(matches, MentionMatch{
				Start:    pos,
				End:      end,
				Username: append([]byte(nil), username...),
			})
		}
		if end == pos+1 {
			pos++
		} else {
			pos = end
		}
	}
	return matches
}
