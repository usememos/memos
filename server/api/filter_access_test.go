package api

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	filterpkg "github.com/usememos/memos/filter"
)

func TestCollectSpaceFilterNamesAllowsNegatedResourceEquality(t *testing.T) {
	tests := []struct {
		name   string
		engine func() (*filterpkg.Engine, error)
		filter string
	}{
		{
			name:   "memo",
			engine: filterpkg.DefaultEngine,
			filter: `!(space == "spaces/team")`,
		},
		{
			name:   "memo with another field",
			engine: filterpkg.DefaultEngine,
			filter: `parent == null && !(space == "spaces/team")`,
		},
		{
			name:   "attachment",
			engine: filterpkg.DefaultAttachmentEngine,
			filter: `!(space == "spaces/team")`,
		},
		{
			name:   "attachment with another field",
			engine: filterpkg.DefaultAttachmentEngine,
			filter: `memo_id == null && !(space == "spaces/team")`,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			engine, err := tt.engine()
			require.NoError(t, err)
			program, err := engine.Compile(context.Background(), tt.filter)
			require.NoError(t, err)
			names := map[string]struct{}{}
			require.NoError(t, collectSpaceFilterNames(program.ConditionTree(), false, names))
			require.Equal(t, map[string]struct{}{"spaces/team": {}}, names)
		})
	}
}

func TestCollectSpaceFilterNamesRejectsUnsupportedSpaceExpressions(t *testing.T) {
	engine, err := filterpkg.DefaultEngine()
	require.NoError(t, err)

	tests := []struct {
		name   string
		filter string
	}{
		{name: "direct inequality", filter: `space != "spaces/team"`},
		{name: "in", filter: `space in ["spaces/team"]`},
		{name: "negated in", filter: `!(space in ["spaces/team"])`},
		{name: "negated null equality", filter: `!(space == null)`},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			program, compileErr := engine.Compile(context.Background(), tt.filter)
			if compileErr != nil {
				return
			}
			names := map[string]struct{}{}
			require.Error(t, collectSpaceFilterNames(program.ConditionTree(), false, names))
		})
	}
}

func TestCollectSpaceFilterNamesAllowsSupportedSpaceExpressions(t *testing.T) {
	engine, err := filterpkg.DefaultEngine()
	require.NoError(t, err)

	tests := []struct {
		name   string
		filter string
	}{
		{name: "resource equality", filter: `space == "spaces/team"`},
		{name: "null equality", filter: `space == null`},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			program, err := engine.Compile(context.Background(), tt.filter)
			require.NoError(t, err)
			require.NoError(t, collectSpaceFilterNames(program.ConditionTree(), false, map[string]struct{}{}))
		})
	}
}
