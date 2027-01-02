package renderer

import (
	"bytes"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/yuin/goldmark"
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

func TestMarkdownRendererListItemIndentation(t *testing.T) {
	md := goldmark.New(goldmark.WithExtensions(extension.GFM))

	tests := []struct {
		name     string
		input    string
		expected string
	}{
		{
			name:     "fenced code block with indented lines in list item",
			input:    "- Example\n  \n  ```python\n  if True:\n    print(\"hi\")\n  ```",
			expected: "- Example\n  \n  ```python\n  if True:\n    print(\"hi\")\n  ```",
		},
		{
			name:     "fenced code block with 4-space indented lines in ordered list item",
			input:    "1. Example\n   \n   ```go\n   func main() {\n       fmt.Println(\"hi\")\n   }\n   ```",
			expected: "1. Example\n   \n   ```go\n   func main() {\n       fmt.Println(\"hi\")\n   }\n   ```",
		},
		{
			name:     "indented code block in list item",
			input:    "- Item\n  \n      indented code\n",
			expected: "- Item\n  \n      indented code\n",
		},
		{
			name:     "three-level nested ordered list with two-digit marker",
			input:    "10. Parent\n    1. Child\n       1. Grandchild",
			expected: "10. Parent\n    1. Child\n       1. Grandchild",
		},
		{
			name:     "list inside nested blockquote",
			input:    "> > - Item",
			expected: "> > - Item",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			source := []byte(tt.input)
			doc := md.Parser().Parse(text.NewReader(source))
			require.NotNil(t, doc)

			rendered := NewMarkdownRenderer().Render(doc, source)
			assert.Equal(t, tt.expected, rendered)

			var wantHTML, gotHTML bytes.Buffer
			require.NoError(t, md.Convert(source, &wantHTML))
			require.NoError(t, md.Convert([]byte(rendered), &gotHTML))
			assert.Equal(t, wantHTML.String(), gotHTML.String())
		})
	}
}
