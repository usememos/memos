package markdown

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestExtractDueTime(t *testing.T) {
	t.Parallel()
	unix := func(value string) int64 {
		parsed, err := time.Parse(time.RFC3339, value)
		require.NoError(t, err)
		return parsed.Unix()
	}
	tests := []struct {
		name    string
		content string
		want    int64
		ok      bool
	}{
		{name: "none", content: "plain memo"},
		{name: "date", content: "pay rent !due(2026-03-15)", want: unix("2026-03-15T23:59:59Z"), ok: true},
		{name: "date and time", content: "call !due(2026-03-15:09:30) please", want: unix("2026-03-15T09:30:00Z"), ok: true},
		{name: "first valid wins", content: "!due(2026-02-30) then !due(2026-03-01)", want: unix("2026-03-01T23:59:59Z"), ok: true},
		{name: "invalid time", content: "!due(2026-03-01:25:00)"},
		{name: "code span", content: "write `!due(2026-03-01)` to set one"},
		{name: "fenced code", content: "```\n!due(2026-03-01)\n```\nnothing"},
		{name: "after fenced code", content: "~~~md\n!due(2026-03-01)\n~~~\n!due(2026-04-01:08:00)", want: unix("2026-04-01T08:00:00Z"), ok: true},
		{name: "malformed", content: "!due(2026-3-1)"},
		{name: "year zero skipped", content: "!due(0000-01-01) then !due(0001-01-01)", want: unix("0001-01-01T23:59:59Z"), ok: true},
		{name: "year zero alone", content: "!due(0000-12-31:10:00)"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got, ok := ExtractDueTime(tc.content)
			require.Equal(t, tc.ok, ok)
			require.Equal(t, tc.want, got)
		})
	}
}
