package api

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	filterpkg "github.com/usememos/memos/filter"
)

func TestCollectSpaceFilterNames(t *testing.T) {
	tests := []struct {
		filter   string
		expected []string
	}{
		{filter: `space == "spaces/team"`, expected: []string{"spaces/team"}},
		{filter: `"spaces/team" == space`, expected: []string{"spaces/team"}},
		{filter: `space != "spaces/team"`, expected: []string{"spaces/team"}},
		{filter: `!(space == "spaces/team")`, expected: []string{"spaces/team"}},
		{filter: `!(space != "spaces/team")`, expected: []string{"spaces/team"}},
		{filter: `space in ["spaces/team", "spaces/other"]`, expected: []string{"spaces/other", "spaces/team"}},
		{filter: `!(space in ["spaces/team", "spaces/other"])`, expected: []string{"spaces/other", "spaces/team"}},
		{filter: `space == "spaces/team" || !(space in ["spaces/other"])`, expected: []string{"spaces/other", "spaces/team"}},
		{filter: `creator == "users/alice" && space != "spaces/team"`, expected: []string{"spaces/team"}},
		{filter: `space in []`},
		{filter: `space == null`},
		{filter: `space != null`},
		{filter: `!(space == null)`},
	}
	engines := map[string]func() (*filterpkg.Engine, error){
		"memo":       filterpkg.DefaultEngine,
		"attachment": filterpkg.DefaultAttachmentEngine,
	}

	for schema, newEngine := range engines {
		engine, err := newEngine()
		require.NoError(t, err)
		for _, tt := range tests {
			t.Run(schema+"/"+tt.filter, func(t *testing.T) {
				program, err := engine.Compile(context.Background(), tt.filter)
				require.NoError(t, err)
				names := map[string]struct{}{}
				require.NoError(t, collectSpaceFilterNames(program.ConditionTree(), names))
				actual := make([]string, 0, len(names))
				for name := range names {
					actual = append(actual, name)
				}
				require.ElementsMatch(t, tt.expected, actual)
			})
		}
	}
}

func TestCollectSpaceFilterNamesRejectsUnsupportedSpaceExpressions(t *testing.T) {
	engine, err := filterpkg.DefaultEngine()
	require.NoError(t, err)

	for _, filter := range []string{
		`space < "spaces/team"`,
		`space == 1`,
		`space in ["spaces/team", null]`,
		`space in ["spaces/team", 1]`,
		`"spaces/team" in space`,
		`content in [space]`,
		`content == space`,
		`space.startsWith("spaces/")`,
	} {
		t.Run(filter, func(t *testing.T) {
			program, compileErr := engine.Compile(context.Background(), filter)
			if compileErr != nil {
				return
			}
			require.Error(t, collectSpaceFilterNames(program.ConditionTree(), map[string]struct{}{}))
		})
	}
}
