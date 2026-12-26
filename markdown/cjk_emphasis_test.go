package markdown

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Emphasis ending with punctuation before CJK text (#6855): the closing
// delimiter follows punctuation and precedes a CJK letter, so under the
// CommonMark flanking rules it can open but not close. CJK scripts count as
// punctuation for flanking, matching the web editor.
func TestSnippetCJKEmphasis(t *testing.T) {
	svc := NewService()
	tests := []struct {
		name    string
		content string
		want    string
	}{
		{"bold ends with punctuation", "**前沿（frontier）**这种", "前沿（frontier）这种"},
		{"bold mid sentence", "这是**前沿（frontier）**模型", "这是前沿（frontier）模型"},
		{"bold ends with period", "**前沿。**这种", "前沿。这种"},
		{"bold starts with punctuation", "这是**（前沿）**模型", "这是（前沿）模型"},
		{"japanese", "これは**（最前線）**です", "これは（最前線）です"},
		{"korean", "이것은**（frontier）**모델", "이것은（frontier）모델"},
		{"italic", "*前沿。*这种", "前沿。这种"},
		{"underscore", "_前沿。_这种", "前沿。这种"},
		{"strikethrough", "~~前沿。~~这种", "前沿。这种"},
		{"latin stays literal", "a**（b）**c", "a**（b）**c"},
		{"intraword underscore", "foo_bar_baz", "foo_bar_baz"},
		{"spaces stay literal", "** 前沿。 **这种", "** 前沿。 **这种"},
		{"code span untouched", "`**前沿。**这种`", "**前沿。**这种"},
		{"plain bold before cjk", "**前沿**这种", "前沿这种"},
		{"plain bold latin", "**bold** text", "bold text"},
		{"escaped stays literal", `\**前沿。**这种`, "**前沿。**这种"},
		{"isolated delimiter", "**", "**"},
		{"empty emphasis", "****", ""}, // goldmark consumes it, unchanged
		{"bold italic", "***前沿。***这种", "前沿。这种"},
		{"in link text", "[**前沿。**这种](https://example.com)", "前沿。这种"},
		{"single tilde strikethrough", "~前沿。~这种", "前沿。这种"},
		{"bopomofo", "**前沿。**ㄓㄜˋ", "前沿。ㄓㄜˋ"},
		{"bopomofo both sides", "**ㄅ。**ㄅ", "ㄅ。ㄅ"},
		{"bopomofo extended", "**前沿。**ㆠ", "前沿。ㆠ"},
		{"bopomofo tone mark", "**前沿。**ˊ", "前沿。ˊ"},
		// Characters shared between scripts (Unicode Script_Extensions)
		// count in the editor, so they count here too: the prolonged
		// sound mark, iteration marks, and their halfwidth forms.
		{"prolonged sound mark", "コーヒー**（温）**です", "コーヒー（温）です"},
		{"halfwidth prolonged sound mark", "ｰ**（温）**です", "ｰ（温）です"},
		{"halfwidth voiced mark", "かﾞ**（温）**です", "かﾞ（温）です"},
		{"ideographic closing mark", "**前沿。**〆", "前沿。〆"},
		{"vertical kana repeat", "**前沿。**〱", "前沿。〱"},
		{"masu mark", "**前沿。**〼", "前沿。〼"},
		{"iteration mark", "**前沿。**々", "前沿。々"},
		{"halfwidth katakana", "**前沿。**ｦ", "前沿。ｦ"},
		{"hangul compat letter", "**전。**ㄱ", "전。ㄱ"},
		// Non-letters in CJK script tables (enclosed forms,
		// ideographic number zero) are not letters in the editor, so
		// they do not promote here either.
		{"enclosed stays literal", "**前沿。**㈠", "**前沿。**㈠"},
		{"ideographic zero stays literal", "**前沿。**〇", "**前沿。**〇"},
		{"mixed script close", "**中文**abc", "中文abc"},
		{"mixed script open", "abc**中文**", "abc中文"},
		{"mixed script italic close", "*中文*abc", "中文abc"},
		{"mixed script italic open", "abc*中文*", "abc中文"},
		{"mixed script strike close", "~~中文~~abc", "中文abc"},
		{"mixed script strike open", "abc~~中文~~", "abc中文"},
		{"cjk intraword underscore", "中_文_中", "中_文_中"},
		// Mixed-length runs that already matched before the CJK
		// exception must keep matching: the promoted eligibility
		// must not trigger the rule of three.
		{"mixed length close", "**中文*。", "*中文。"},
		{"mixed length open", "。*中文**", "。中文*"},
		{"mixed length short open", "*中文**。", "中文*。"},
		{"mixed length short close", "。**中文*", "。*中文"},
		{"mixed length underscore close", "__中文_。", "_中文。"},
		{"mixed length underscore open", "。_中文__", "。中文_"},
		{"mixed length strike close", "~~中文~。", "~中文。"},
		{"mixed length strike open", "~中文~~。", "中文~。"},
		{"mixed length cjk pattern stays literal", "这是*（前沿）**模型", "这是*（前沿）**模型"},
		{"mixed length cjk pattern stays literal 2", "这是**（前沿）*模型", "这是**（前沿）*模型"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := svc.GenerateSnippet([]byte(tt.content), 100)
			require.NoError(t, err)
			assert.Equal(t, tt.want, got)
		})
	}
}

func TestRenderMarkdownCJKEmphasisRoundTrip(t *testing.T) {
	svc := NewService()
	for _, content := range []string{
		"**前沿（frontier）**这种",
		"这是**（前沿）**模型",
		"~~前沿。~~这种",
		"a**（b）**c",
	} {
		got, err := svc.RenderMarkdown([]byte(content))
		require.NoError(t, err)
		assert.Equal(t, content, got, content)
	}
}
