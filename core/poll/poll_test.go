package poll

import (
	"testing"

	"github.com/stretchr/testify/require"
)

const id = "0d1f6c2e-8a1b-4c3d-9e8f-1a2b3c4d5e6f"

func TestFind(t *testing.T) {
	t.Parallel()
	content := "Lunch?\n\n```poll\nid: " + id + "\nquestion: \"Where: today?\"\ntype: multiple\noptions:\n  - Office\n  - \" Park \"\n  - \"\"\n```\n"
	definition := Find(content, id)
	require.NotNil(t, definition)
	require.Equal(t, "Where: today?", definition.Question)
	require.Equal(t, TypeMultiple, definition.Type)
	require.Equal(t, []string{"Office", "Park"}, definition.Options)

	require.Nil(t, Find(content, "0d1f6c2e-8a1b-4c3d-9e8f-000000000000"), "another id")
	require.Nil(t, Find(content, "not-a-uuid"))
	require.Nil(t, Find("```poll\nid: "+id+"\nquestion: Q\noptions: [only]\n```", id), "fewer than two options")
	require.Nil(t, Find("```js\nid: "+id+"\nquestion: Q\noptions: [a, b]\n```", id), "not a poll block")
	require.Nil(t, Find("```poll\n: : bad yaml\n```", id))

	unclosed := Find("````poll\nid: "+id+"\nquestion: Q\noptions: [a, b]", id)
	require.NotNil(t, unclosed, "an unclosed fence runs to the end")
	require.Equal(t, TypeSingle, unclosed.Type)
}

func TestHash(t *testing.T) {
	t.Parallel()
	a := &Definition{Question: "Q", Type: TypeSingle, Options: []string{"a", "b"}}
	b := &Definition{Question: "Other question", Type: TypeSingle, Options: []string{"a", "b"}}
	require.Equal(t, a.Hash(), b.Hash(), "the question does not affect votes")
	require.NotEqual(t, a.Hash(), (&Definition{Type: TypeSingle, Options: []string{"b", "a"}}).Hash())
	require.NotEqual(t, a.Hash(), (&Definition{Type: TypeMultiple, Options: []string{"a", "b"}}).Hash())
	require.NotEqual(t, (&Definition{Options: []string{"a\x00b"}}).Hash(), (&Definition{Options: []string{"a", "b"}}).Hash())
}

func TestValidateSelection(t *testing.T) {
	t.Parallel()
	single := &Definition{Type: TypeSingle, Options: []string{"a", "b", "c"}}
	require.NoError(t, single.ValidateSelection(nil))
	require.NoError(t, single.ValidateSelection([]int32{2}))
	require.NoError(t, single.ValidateSelection([]int32{1, 1}))
	require.Error(t, single.ValidateSelection([]int32{0, 1}))
	require.Error(t, single.ValidateSelection([]int32{3}))
	require.Error(t, single.ValidateSelection([]int32{-1}))
	multiple := &Definition{Type: TypeMultiple, Options: []string{"a", "b"}}
	require.NoError(t, multiple.ValidateSelection([]int32{0, 1}))
}
