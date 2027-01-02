package extensions

import (
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	goldmarkextension "github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

type taskListExtension struct{}

// TaskListExtension adds GFM task lists.
var TaskListExtension = &taskListExtension{}

func (*taskListExtension) Extend(markdown goldmark.Markdown) {
	markdown.Parser().AddOptions(parser.WithInlineParsers(
		util.Prioritized(taskCheckBoxParser{goldmarkextension.NewTaskCheckBoxParser()}, 0),
	))
}

type taskCheckBoxParser struct{ parser.InlineParser }

// GFM and the editor need whitespace after a checkbox, goldmark does not: it
// takes the "[X]" of "- [X](https://x.com)" for a checked box.
func (p taskCheckBoxParser) Parse(parent ast.Node, reader text.Reader, pc parser.Context) ast.Node {
	if line, _ := reader.PeekLine(); len(line) > 3 && !util.IsSpace(line[3]) {
		return nil
	}
	return p.InlineParser.Parse(parent, reader, pc)
}
