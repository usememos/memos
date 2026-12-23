package extensions

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/yuin/goldmark"
)

func TestHighlight(t *testing.T) {
	md := goldmark.New(goldmark.WithExtensions(HighlightExtension, NewGFMLinkify()))
	// Match @usememos/editor's inline syntax, including its CJK punctuation boundaries.
	for _, tt := range []struct{ input, html string }{
		{"A ==very important== word.", "A <mark>very important</mark> word."},
		{"==a **bold** word==", "<mark>a <strong>bold</strong> word</mark>"},
		{"a==x=y==b", "a<mark>x=y</mark>b"},
		{"这是==「重点」==的", "这是<mark>「重点」</mark>的"},
		{"カレー==（辛口）==です", "カレー<mark>（辛口）</mark>です"},
		{"a==(b)==c", "a==(b)==c"},
		{"a == b and x=y", "a == b and x=y"},
		{"=a= and ===a== and ==b===", "=a= and ===a== and ==b==="},
		{"== spaced == and ==\u00a0word==", "== spaced == and ==\u00a0word=="},
		{"==first\nsecond==", "<mark>first\nsecond</mark>"},
		{"`==code==`", "<code>==code==</code>"},
		{`\==literal==`, "==literal=="},
		{`\===word==`, "=<mark>word</mark>"},
		{`==a & b==`, "<mark>a &amp; b</mark>"},
		{`[==link==](/==path==)`, `<a href="/==path=="><mark>link</mark></a>`},
		{`==https://x.com==`, `<mark><a href="https://x.com">https://x.com</a></mark>`},
		{`https://x.com/a==`, `<a href="https://x.com/a==">https://x.com/a==</a>`},
		{`==https://x.com/a===`, `==<a href="https://x.com/a===">https://x.com/a===</a>`},
	} {
		t.Run(tt.input, func(t *testing.T) {
			var out strings.Builder
			require.NoError(t, md.Convert([]byte(tt.input), &out))
			require.Equal(t, "<p>"+tt.html+"</p>\n", out.String())
		})
	}
}
