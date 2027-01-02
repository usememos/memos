package renderer

import (
	"bytes"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/yuin/goldmark"
	gast "github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"

	"github.com/usememos/memos/markdown/extensions"
)

func TestMarkdownRenderer(t *testing.T) {
	// Create goldmark instance with all extensions
	md := goldmark.New(
		goldmark.WithExtensions(
			extension.GFM,
			extensions.TagExtension,
		),
		goldmark.WithParserOptions(
			parser.WithAutoHeadingID(),
		),
	)

	tests := []struct {
		name     string
		input    string
		expected string
	}{
		{
			name:     "simple text",
			input:    "Hello world",
			expected: "Hello world",
		},
		{
			name:     "paragraph with newlines",
			input:    "First paragraph\n\nSecond paragraph",
			expected: "First paragraph\n\nSecond paragraph",
		},
		{
			name:     "emphasis",
			input:    "This is *italic* and **bold** text",
			expected: "This is *italic* and **bold** text",
		},
		{
			name:     "headings",
			input:    "# Heading 1\n\n## Heading 2\n\n### Heading 3",
			expected: "# Heading 1\n\n## Heading 2\n\n### Heading 3",
		},
		{
			name:     "link",
			input:    "Check [this link](https://example.com)",
			expected: "Check [this link](https://example.com)",
		},
		{
			name:     "image",
			input:    "![alt text](image.png)",
			expected: "![alt text](image.png)",
		},
		{
			name:     "code inline",
			input:    "This is `inline code` here",
			expected: "This is `inline code` here",
		},
		{
			name:     "code inline containing backtick",
			input:    "Use ``a`b`` here",
			expected: "Use ``a`b`` here",
		},
		{
			name:     "code inline wrapped in backticks",
			input:    "Use `` `code` `` here",
			expected: "Use `` `code` `` here",
		},
		{
			name:     "code inline single backtick",
			input:    "Use `` ` `` here",
			expected: "Use `` ` `` here",
		},
		{
			name:     "code inline preserving outer spaces",
			input:    "Use `  padded  ` here",
			expected: "Use `  padded  ` here",
		},
		{
			name:     "code inline all spaces",
			input:    "Use ` ` here",
			expected: "Use ` ` here",
		},
		{
			name:     "code inline spaces and tab",
			input:    "Use ` \t ` here",
			expected: "Use ` \t ` here",
		},
		{
			name:     "code inline keeps minimal delimiter around outer backticks",
			input:    "x ```z `a``b`",
			expected: "x ```z `a``b`",
		},
		{
			name:     "code inline multiline with triple backticks stays inline",
			input:    "``a\nb```c``",
			expected: "`a b```c`",
		},
		{
			name:     "code block fenced",
			input:    "```go\nfunc main() {\n}\n```",
			expected: "```go\nfunc main() {\n}\n```",
		},
		{
			name:     "fenced example containing a code block",
			input:    "````md\n```go\nexample\n```\nmore\n````",
			expected: "````md\n```go\nexample\n```\nmore\n````",
		},
		{
			name:     "tilde block with an indented backtick fence",
			input:    "~~~\n  ````\n~~~",
			expected: "`````\n  ````\n`````",
		},
		{
			name:     "unordered list",
			input:    "- Item 1\n- Item 2\n- Item 3",
			expected: "- Item 1\n- Item 2\n- Item 3",
		},
		{
			name:     "ordered list",
			input:    "1. First\n2. Second\n3. Third",
			expected: "1. First\n2. Second\n3. Third",
		},
		{
			name:     "nested unordered list",
			input:    "- Parent\n  - Child\n  - Second child\n- Sibling",
			expected: "- Parent\n  - Child\n  - Second child\n- Sibling",
		},
		{
			name:     "nested ordered list",
			input:    "1. Parent\n   1. Child\n2. Sibling",
			expected: "1. Parent\n   1. Child\n2. Sibling",
		},
		{
			name:     "blockquote",
			input:    "> This is a quote\n> Second line",
			expected: "> This is a quote\n> Second line",
		},
		{
			name:     "horizontal rule",
			input:    "Text before\n\n---\n\nText after",
			expected: "Text before\n\n---\n\nText after",
		},
		{
			name:     "strikethrough",
			input:    "This is ~~deleted~~ text",
			expected: "This is ~~deleted~~ text",
		},
		{
			name:     "task list",
			input:    "- [x] Completed task\n- [ ] Incomplete task",
			expected: "- [x] Completed task\n- [ ] Incomplete task",
		},
		{
			name:     "tag",
			input:    "This has #tag in it",
			expected: "This has #tag in it",
		},
		{
			name:     "multiple tags",
			input:    "#work #important meeting notes",
			expected: "#work #important meeting notes",
		},
		{
			name:     "complex mixed content",
			input:    "# Meeting Notes\n\n**Date**: 2024-01-01\n\n## Attendees\n- Alice\n- Bob\n\n## Discussion\n\nWe discussed #project status.\n\n```python\nprint('hello')\n```",
			expected: "# Meeting Notes\n\n**Date**: 2024-01-01\n\n## Attendees\n\n- Alice\n- Bob\n\n## Discussion\n\nWe discussed #project status.\n\n```python\nprint('hello')\n```",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// Parse the input
			source := []byte(tt.input)
			reader := text.NewReader(source)
			doc := md.Parser().Parse(reader)
			require.NotNil(t, doc)

			// Render back to markdown
			renderer := NewMarkdownRenderer()
			result := renderer.Render(doc, source)

			// For debugging
			if result != tt.expected {
				t.Logf("Input:    %q", tt.input)
				t.Logf("Expected: %q", tt.expected)
				t.Logf("Got:      %q", result)
			}

			assert.Equal(t, tt.expected, result)
		})
	}
}

func TestMarkdownRendererPreservesStructure(t *testing.T) {
	// Test that parsing and rendering preserves structure
	md := goldmark.New(
		goldmark.WithExtensions(
			extension.GFM,
			extensions.TagExtension,
		),
	)

	inputs := []string{
		"# Title\n\nParagraph",
		"**Bold** and *italic*",
		"- List\n- Items",
		"#tag #another",
		"> Quote",
	}

	renderer := NewMarkdownRenderer()

	for _, input := range inputs {
		t.Run(input, func(t *testing.T) {
			source := []byte(input)
			reader := text.NewReader(source)
			doc := md.Parser().Parse(reader)

			result := renderer.Render(doc, source)

			// The result should be structurally similar
			// (may have minor formatting differences)
			assert.NotEmpty(t, result)
		})
	}
}

func TestMarkdownRendererDoesNotMutateOrderedListStart(t *testing.T) {
	md := goldmark.New(goldmark.WithExtensions(extension.GFM))
	source := []byte("3. Third\n4. Fourth\n5. Fifth")
	doc := md.Parser().Parse(text.NewReader(source))
	require.NotNil(t, doc)

	renderer := NewMarkdownRenderer()
	assert.Equal(t, "3. Third\n4. Fourth\n5. Fifth", renderer.Render(doc, source))
	assert.Equal(t, "3. Third\n4. Fourth\n5. Fifth", renderer.Render(doc, source))
}

func TestMarkdownRendererLinkAndImageTargets(t *testing.T) {
	md := goldmark.New(goldmark.WithExtensions(extension.GFM))
	renderHTML := func(src string) string {
		var buf bytes.Buffer
		require.NoError(t, md.Convert([]byte(src), &buf))
		return buf.String()
	}

	tests := []struct {
		name     string
		input    string
		expected string
	}{
		{
			name:     "link destination with spaces",
			input:    `[doc](<https://example.com/my file.pdf>)`,
			expected: `[doc](<https://example.com/my file.pdf>)`,
		},
		{
			name:     "image destination with spaces",
			input:    `![pic](</file/attachments/uid1/my photo.png>)`,
			expected: `![pic](</file/attachments/uid1/my photo.png>)`,
		},
		{
			name:     "link destination with unbalanced closing paren",
			input:    `[doc](<https://example.com/a)b>)`,
			expected: `[doc](<https://example.com/a)b>)`,
		},
		{
			name:     "link destination with unbalanced opening paren",
			input:    `[doc](<https://example.com/a(b>)`,
			expected: `[doc](<https://example.com/a(b>)`,
		},
		{
			name:     "link destination with balanced parens stays bare",
			input:    `[wiki](https://en.wikipedia.org/wiki/Foo_(bar))`,
			expected: `[wiki](https://en.wikipedia.org/wiki/Foo_(bar))`,
		},
		{
			name:     "empty destination with title keeps angle brackets",
			input:    `[doc](<> "empty target")`,
			expected: `[doc](<> "empty target")`,
		},
		{
			name:     "empty destination without title stays empty",
			input:    `[doc]()`,
			expected: `[doc]()`,
		},
		{
			name:     "single-quoted title containing double quotes",
			input:    `[doc](/path 'say "hi"')`,
			expected: `[doc](/path "say \"hi\"")`,
		},
		{
			name:     "parenthesized title containing double and single quotes",
			input:    `[doc](/path (say "hi" & 'bye'))`,
			expected: `[doc](/path "say \"hi\" & 'bye'")`,
		},
		{
			name:     "double-quoted title with escaped quotes is not double-escaped",
			input:    `[doc](/path "say \"hi\"")`,
			expected: `[doc](/path "say \"hi\"")`,
		},
		{
			name:     "single-quoted title with escaped backslash before quote",
			input:    `[doc](/path 'a\\"b')`,
			expected: `[doc](/path "a\\\"b")`,
		},
		{
			name:     "image with unbalanced paren and quoted title",
			input:    `![pic](</file/attachments/uid1/a)b.png> 'my "photo"')`,
			expected: `![pic](</file/attachments/uid1/a)b.png> "my \"photo\"")`,
		},
		{
			name:     "reference link with spaces and quotes in title",
			input:    "[doc][ref]\n\n[ref]: </my file.pdf> 'say \"hi\"'",
			expected: "[doc](</my file.pdf> \"say \\\"hi\\\"\")\n\n",
		},
		{
			name:     "escaped paren in bare destination stays bare",
			input:    `[doc](/path/a\(1\).pdf)`,
			expected: `[doc](/path/a\(1\).pdf)`,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			source := []byte(tt.input)
			doc := md.Parser().Parse(text.NewReader(source))
			require.NotNil(t, doc)

			rendered := NewMarkdownRenderer().Render(doc, source)
			assert.Equal(t, tt.expected, rendered)
			assert.Equal(t, renderHTML(tt.input), renderHTML(rendered))
		})
	}
}

func TestMarkdownRendererLinkTargetProgrammaticAST(t *testing.T) {
	md := goldmark.New(goldmark.WithExtensions(extension.GFM))

	source := []byte("label")
	doc := gast.NewDocument()
	p := gast.NewParagraph()
	link := gast.NewLink()
	link.Destination = []byte("a <b > c\\")
	link.Title = []byte(`ends with \`)
	link.AppendChild(link, gast.NewTextSegment(text.NewSegment(0, len(source))))
	p.AppendChild(p, link)
	doc.AppendChild(doc, p)

	rendered := NewMarkdownRenderer().Render(doc, source)
	assert.Equal(t, `[label](<a \<b \> c\\> "ends with \\")`, rendered)

	reparsed := md.Parser().Parse(text.NewReader([]byte(rendered)))
	var gotLink *gast.Link
	_ = gast.Walk(reparsed, func(n gast.Node, entering bool) (gast.WalkStatus, error) {
		if entering && gotLink == nil {
			if l, ok := n.(*gast.Link); ok {
				gotLink = l
			}
		}
		return gast.WalkContinue, nil
	})
	require.NotNil(t, gotLink)
	assert.Equal(t, `a \<b \> c\\`, string(gotLink.Destination))
	assert.Equal(t, `ends with \\`, string(gotLink.Title))
}
