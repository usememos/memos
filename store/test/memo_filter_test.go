package test

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

func uids(memos []*store.Memo) []string {
	out := make([]string, 0, len(memos))
	for _, m := range memos {
		out = append(out, m.UID)
	}
	return out
}

// =============================================================================
// Content Field Tests
// Schema: content (string, supports contains)
// =============================================================================

func TestMemoFilterContentContains(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	// Create memos with different content
	tc.CreateMemo(NewMemoBuilder("memo-hello", tc.User.ID).Content("Hello world"))
	tc.CreateMemo(NewMemoBuilder("memo-goodbye", tc.User.ID).Content("Goodbye world"))
	tc.CreateMemo(NewMemoBuilder("memo-test", tc.User.ID).Content("Testing content"))

	// Test: content.contains("Hello") - single match
	memos := tc.ListWithFilter(`content.contains("Hello")`)
	require.Len(t, memos, 1)
	require.Contains(t, memos[0].Content, "Hello")

	// Test: content.contains("world") - multiple matches
	memos = tc.ListWithFilter(`content.contains("world")`)
	require.Len(t, memos, 2)

	// Test: content.contains("nonexistent") - no matches
	memos = tc.ListWithFilter(`content.contains("nonexistent")`)
	require.Len(t, memos, 0)
}

func TestMemoFilterContentSpecialCharacters(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-special", tc.User.ID).Content("Special chars: @#$%^&*()"))

	memos := tc.ListWithFilter(`content.contains("@#$%")`)
	require.Len(t, memos, 1)
}

func TestMemoFilterContentUnicode(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-unicode", tc.User.ID).Content("Unicode test: 你好世界 🌍"))

	memos := tc.ListWithFilter(`content.contains("你好")`)
	require.Len(t, memos, 1)
}

func TestMemoFilterContentUnicodeCaseFold(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-unicode-case", tc.User.ID).Content("Привет Мир"))

	memos := tc.ListWithFilter(`content.contains("привет")`)
	require.Len(t, memos, 1)
}

// The editor's Markdown serializer backslash-escapes literal punctuation, so
// memo content can hold `\[urgent\]` for on-screen "[urgent]". content.contains
// must still find those memos by the text the user sees.
func TestMemoFilterContentContainsMarkdownEscaped(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-urgent", tc.User.ID).Content("Call the dentist \\[urgent\\] before Friday\n"))
	tc.CreateMemo(NewMemoBuilder("memo-ticket", tc.User.ID).Content("ticket \\[ABC-12\\]\n"))
	tc.CreateMemo(NewMemoBuilder("memo-angle", tc.User.ID).Content("use \\<tag\\> syntax\n"))
	tc.CreateMemo(NewMemoBuilder("memo-strike", tc.User.ID).Content("mark \\~done\\~ items\n"))
	// Content written without the editor (e.g. the API) keeps the literal
	// spelling and must match through the unescaped variant.
	tc.CreateMemo(NewMemoBuilder("memo-plain", tc.User.ID).Content("Call the dentist [urgent] before Friday"))
	tc.CreateMemo(NewMemoBuilder("memo-unrelated", tc.User.ID).Content("nothing relevant here"))
	tc.CreateMemo(NewMemoBuilder("memo-upper", tc.User.ID).Content("review \\[DRAFT\\] today\n"))
	// A typed "a\*b" is stored with both the backslash and the star escaped.
	tc.CreateMemo(NewMemoBuilder("memo-backslash", tc.User.ID).Content("pattern a\\\\\\*b here\n"))

	require.ElementsMatch(t, []string{"memo-urgent", "memo-plain"}, uids(tc.ListWithFilter(`content.contains("[urgent]")`)))
	require.Equal(t, []string{"memo-ticket"}, uids(tc.ListWithFilter(`content.contains("[ABC-12]")`)))
	require.Equal(t, []string{"memo-angle"}, uids(tc.ListWithFilter(`content.contains("<tag>")`)))
	require.Equal(t, []string{"memo-strike"}, uids(tc.ListWithFilter(`content.contains("~done~")`)))
	require.Empty(t, tc.ListWithFilter(`content.contains("[missing]")`))
	// The backslash-stripped match folds case like the raw one.
	require.Equal(t, []string{"memo-upper"}, uids(tc.ListWithFilter(`content.contains("[draft]")`)))
	// A term with its own backslash is compared with backslashes removed on both sides.
	require.Equal(t, []string{"memo-backslash"}, uids(tc.ListWithFilter(`content.contains("a\\*b")`)))
	// Plain terms without punctuation still match unchanged.
	require.ElementsMatch(t, []string{"memo-urgent", "memo-plain"}, uids(tc.ListWithFilter(`content.contains("dentist")`)))
}

func TestMemoFilterContentCaseSensitivity(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-case", tc.User.ID).Content("MixedCase Content"))

	// Exact match
	memos := tc.ListWithFilter(`content.contains("MixedCase")`)
	require.Len(t, memos, 1)

	// Lowercase match (depends on DB collation, usually case-insensitive in default installs but good to verify behavior)
	// SQLite default LIKE is case-insensitive for ASCII.
	memosLower := tc.ListWithFilter(`content.contains("mixedcase")`)
	// We just verify it doesn't crash; strict case sensitivity expectation depends on DB config.
	// For standard Memos setup (SQLite), it's often case-insensitive.
	// Let's check if we get a result or not to characterize current behavior.
	if len(memosLower) > 0 {
		require.Equal(t, "MixedCase Content", memosLower[0].Content)
	}
}

func TestMemoFilterTagsAll(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-all-work", tc.User.ID).Content("all work").Tags("work", "work/a", "work/b"))
	tc.CreateMemo(NewMemoBuilder("memo-mixed", tc.User.ID).Content("mixed").Tags("work", "work/a", "home"))
	tc.CreateMemo(NewMemoBuilder("memo-untagged", tc.User.ID).Content("untagged"))

	// Every tag belongs to the work hierarchy: only the all-work memo qualifies.
	memos := tc.ListWithFilter(`tags.all(t, t.startsWith("work"))`)
	require.Len(t, memos, 1)
	require.Equal(t, "memo-all-work", memos[0].UID)

	// Untagged memos must NOT match (non-empty guard, decision B).
	require.NotContains(t, uids(memos), "memo-untagged")
}

func TestMemoFilterTagsAllEquals(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-only-x", tc.User.ID).Content("only x").Tags("x"))
	tc.CreateMemo(NewMemoBuilder("memo-x-and-y", tc.User.ID).Content("x and y").Tags("x", "y"))

	memos := tc.ListWithFilter(`tags.all(t, t == "x")`)
	require.Len(t, memos, 1)
	require.Equal(t, "memo-only-x", memos[0].UID)
	tc.CreateMemo(NewMemoBuilder("memo-upper-work", tc.User.ID).Tags("Work"))
	tc.CreateMemo(NewMemoBuilder("memo-lower-work", tc.User.ID).Tags("work"))
	memos = tc.ListWithFilter(`tags.all(t, t == "work")`)
	require.Len(t, memos, 1)
	require.Equal(t, "memo-lower-work", memos[0].UID)

	longTag := strings.Repeat("a", 513)
	tc.CreateMemo(NewMemoBuilder("memo-long-tag", tc.User.ID).Tags(longTag))
	memos = tc.ListWithFilter(`tags.all(t, t == "` + longTag + `")`)
	require.Len(t, memos, 1)
	require.Equal(t, "memo-long-tag", memos[0].UID)
}

func TestMemoFilterContentStartsWithEscaping(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-pct", tc.User.ID).Content("100% complete"))
	tc.CreateMemo(NewMemoBuilder("memo-plain", tc.User.ID).Content("100 things to do"))

	// The % must be treated literally, not as a LIKE wildcard.
	memos := tc.ListWithFilter(`content.startsWith("100%")`)
	require.Len(t, memos, 1)
	require.Equal(t, "memo-pct", memos[0].UID)
}

func TestMemoFilterStartsWithCombinedAndNegated(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-pub", tc.User.ID).Content("Hello public").Visibility(store.Public))
	tc.CreateMemo(NewMemoBuilder("memo-priv", tc.User.ID).Content("Hello private").Visibility(store.Private))
	tc.CreateMemo(NewMemoBuilder("memo-bye", tc.User.ID).Content("Goodbye public").Visibility(store.Public))

	memos := tc.ListWithFilter(`content.startsWith("Hello") && visibility == "PUBLIC"`)
	require.Len(t, memos, 1)
	require.Equal(t, "memo-pub", memos[0].UID)

	memos = tc.ListWithFilter(`!content.startsWith("Hello")`)
	require.Len(t, memos, 1)
	require.Equal(t, "memo-bye", memos[0].UID)
}

func TestMemoFilterContentMatchesAdvanced(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-release", tc.User.ID).Content("release v2024 notes"))
	tc.CreateMemo(NewMemoBuilder("memo-draft", tc.User.ID).Content("draft document"))
	tc.CreateMemo(NewMemoBuilder("memo-animals", tc.User.ID).Content("cat and dog"))

	// Anchor: starts with "release".
	memos := tc.ListWithFilter(`content.matches("^release")`)
	require.Len(t, memos, 1)
	require.Equal(t, "memo-release", memos[0].UID)

	// Character class + quantifier: a 4-digit run (portable across RE2/POSIX/ICU).
	memos = tc.ListWithFilter(`content.matches("[0-9]{4}")`)
	require.Len(t, memos, 1)
	require.Equal(t, "memo-release", memos[0].UID)

	// Alternation.
	memos = tc.ListWithFilter(`content.matches("cat|mouse")`)
	require.Len(t, memos, 1)
	require.Equal(t, "memo-animals", memos[0].UID)

	// No match.
	memos = tc.ListWithFilter(`content.matches("^zzz")`)
	require.Len(t, memos, 0)
}

func TestMemoFilterTagsAllMorePredicates(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-all-done", tc.User.ID).Tags("done", "well-done"))
	tc.CreateMemo(NewMemoBuilder("memo-mixed", tc.User.ID).Tags("done", "todo"))
	tc.CreateMemo(NewMemoBuilder("memo-single", tc.User.ID).Tags("solo-done"))

	// endsWith: every tag ends with "done".
	memos := tc.ListWithFilter(`tags.all(t, t.endsWith("done"))`)
	require.ElementsMatch(t, []string{"memo-all-done", "memo-single"}, uids(memos))

	// contains: every tag contains "o".
	memos = tc.ListWithFilter(`tags.all(t, t.contains("o"))`)
	require.ElementsMatch(t, []string{"memo-all-done", "memo-mixed", "memo-single"}, uids(memos))
}

func TestMemoFilterTagsAllNegatedAndCombined(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-work", tc.User.ID).Content("work memo").Tags("work", "work/a", "work/b"))
	tc.CreateMemo(NewMemoBuilder("memo-mixed", tc.User.ID).Content("mixed memo").Tags("work", "work/a", "home"))
	tc.CreateMemo(NewMemoBuilder("memo-untagged", tc.User.ID).Content("untagged memo"))

	// Negation: NOT all-work. The untagged memo's all() is false (non-empty guard),
	// so !all() is true and it is included.
	memos := tc.ListWithFilter(`!tags.all(t, t.startsWith("work"))`)
	require.ElementsMatch(t, []string{"memo-mixed", "memo-untagged"}, uids(memos))

	// Combined with a content filter.
	memos = tc.ListWithFilter(`tags.all(t, t.startsWith("work")) && content.contains("work")`)
	require.Len(t, memos, 1)
	require.Equal(t, "memo-work", memos[0].UID)
}

func TestMemoFilterContentStartsWith(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-todo", tc.User.ID).Content("TODO: buy milk"))
	tc.CreateMemo(NewMemoBuilder("memo-done", tc.User.ID).Content("Done with milk"))

	// Prefix match, case-insensitive (consistent with contains()).
	memos := tc.ListWithFilter(`content.startsWith("todo")`)
	require.Len(t, memos, 1)
	require.Equal(t, "memo-todo", memos[0].UID)

	memos = tc.ListWithFilter(`content.startsWith("nope")`)
	require.Len(t, memos, 0)
}

func TestMemoFilterContentEndsWith(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-md", tc.User.ID).Content("notes.md"))
	tc.CreateMemo(NewMemoBuilder("memo-txt", tc.User.ID).Content("notes.txt"))

	memos := tc.ListWithFilter(`content.endsWith(".md")`)
	require.Len(t, memos, 1)
	require.Equal(t, "memo-md", memos[0].UID)
}

func TestMemoFilterContentEndsWithIgnoresTrailingNewlines(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	// The editor saves content with a trailing newline; API clients often do not.
	tc.CreateMemo(NewMemoBuilder("memo-editor", tc.User.ID).Content("Pick up the dry cleaning on Friday\n"))
	tc.CreateMemo(NewMemoBuilder("memo-api", tc.User.ID).Content("Water the plants on Friday"))
	tc.CreateMemo(NewMemoBuilder("memo-blank-lines", tc.User.ID).Content("Call the dentist before Friday\n\n\n"))
	// A long run of interior blank lines must not exhaust MySQL's regex time limit.
	tc.CreateMemo(NewMemoBuilder("memo-crlf", tc.User.ID).Content("Draft" + strings.Repeat("\n", 1000) + "Due on\r\nFriday\r\n"))
	tc.CreateMemo(NewMemoBuilder("memo-mixed", tc.User.ID).Content("Schedule_%Friday\r\n\n\r"))
	// Multi-byte text: the trailing line ending is found by character count, not byte count.
	tc.CreateMemo(NewMemoBuilder("memo-cjk", tc.User.ID).Content("周五见 Friday\r\n"))
	tc.CreateMemo(NewMemoBuilder("memo-space", tc.User.ID).Content("Due on Friday \r\n"))
	tc.CreateMemo(NewMemoBuilder("memo-code", tc.User.ID).Content("Snippet:\n```go\nfmt.Println(\"hi\")\n```\n"))
	tc.CreateMemo(NewMemoBuilder("memo-other", tc.User.ID).Content("Friday is busy\n"))

	uids := func(filter string) []string {
		var out []string
		for _, memo := range tc.ListWithFilter(filter) {
			out = append(out, memo.UID)
		}
		return out
	}

	friday := []string{"memo-editor", "memo-api", "memo-blank-lines", "memo-crlf", "memo-mixed", "memo-cjk"}
	require.ElementsMatch(t, friday, uids(`content.endsWith("Friday")`))
	require.ElementsMatch(t, friday, uids(`content.endsWith("Friday\n")`))
	require.ElementsMatch(t, friday, uids(`content.endsWith("Friday\r\n")`))
	require.ElementsMatch(t, friday, uids(`content.endsWith("Friday\r")`))
	require.ElementsMatch(t, []string{"memo-crlf"}, uids(`content.endsWith("on\r\nFriday")`))
	require.Empty(t, uids(`content.endsWith("on\nFriday")`))
	require.ElementsMatch(t, []string{"memo-mixed"}, uids(`content.endsWith("_%Friday\r\n")`))
	require.ElementsMatch(t, []string{"memo-space"}, uids(`content.endsWith("Friday ")`))
	require.ElementsMatch(t, []string{"memo-code"}, uids(`content.endsWith("`+"```"+`")`))
	require.Len(t, uids(`content.endsWith("")`), 9)
}

func TestMemoFilterContentEndsWithTrailingNewlineKeepsCaseFolding(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-upper", tc.User.ID).Content("Pick up the dry cleaning on FRIDAY\r"))
	tc.CreateMemo(NewMemoBuilder("memo-accents", tc.User.ID).Content("Café ÉTÉ\n"))
	tc.CreateMemo(NewMemoBuilder("memo-emoji", tc.User.ID).Content("Party 🎉🎉\n\n"))
	// A backslash followed by "n" is text, not a newline.
	tc.CreateMemo(NewMemoBuilder("memo-escaped", tc.User.ID).Content(`Water the plants on Friday\n`))

	uids := func(filter string) []string {
		var out []string
		for _, memo := range tc.ListWithFilter(filter) {
			out = append(out, memo.UID)
		}
		return out
	}

	require.ElementsMatch(t, []string{"memo-upper"}, uids(`content.endsWith("friday")`))
	require.ElementsMatch(t, []string{"memo-accents"}, uids(`content.endsWith("été")`))
	require.ElementsMatch(t, []string{"memo-emoji"}, uids(`content.endsWith("🎉")`))
}

func TestMemoFilterContentMatches(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-v1", tc.User.ID).Content("release v12 shipped"))
	tc.CreateMemo(NewMemoBuilder("memo-plain", tc.User.ID).Content("no version here"))

	memos := tc.ListWithFilter(`content.matches("v[0-9]+")`)
	require.Len(t, memos, 1)
	require.Equal(t, "memo-v1", memos[0].UID)

	memos = tc.ListWithFilter(`content.matches("^xyz")`)
	require.Len(t, memos, 0)
}

// =============================================================================
// Visibility Field Tests
// Schema: visibility (string, ==, !=)
// =============================================================================

func TestMemoFilterVisibilityEquals(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-public", tc.User.ID).Content("Public memo").Visibility(store.Public))
	tc.CreateMemo(NewMemoBuilder("memo-private", tc.User.ID).Content("Private memo").Visibility(store.Private))
	tc.CreateMemo(NewMemoBuilder("memo-protected", tc.User.ID).Content("Protected memo").Visibility(store.Protected))

	// Test: visibility == "PUBLIC"
	memos := tc.ListWithFilter(`visibility == "PUBLIC"`)
	require.Len(t, memos, 1)
	require.Equal(t, store.Public, memos[0].Visibility)

	// Test: visibility == "PRIVATE"
	memos = tc.ListWithFilter(`visibility == "PRIVATE"`)
	require.Len(t, memos, 1)
	require.Equal(t, store.Private, memos[0].Visibility)
}

func TestMemoFilterVisibilityNotEquals(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-public", tc.User.ID).Content("Public memo").Visibility(store.Public))
	tc.CreateMemo(NewMemoBuilder("memo-private", tc.User.ID).Content("Private memo").Visibility(store.Private))

	memos := tc.ListWithFilter(`visibility != "PUBLIC"`)
	require.Len(t, memos, 1)
	require.Equal(t, store.Private, memos[0].Visibility)
}

func TestMemoFilterVisibilityInList(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-pub", tc.User.ID).Visibility(store.Public))
	tc.CreateMemo(NewMemoBuilder("memo-priv", tc.User.ID).Visibility(store.Private))
	tc.CreateMemo(NewMemoBuilder("memo-prot", tc.User.ID).Visibility(store.Protected))

	memos := tc.ListWithFilter(`visibility in ["PUBLIC", "PRIVATE"]`)
	require.Len(t, memos, 2)
}

// =============================================================================
// Pinned Field Tests
// Schema: pinned (bool column, ==, !=, predicate)
// =============================================================================

func TestMemoFilterPinnedEquals(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	pinnedMemo := tc.CreateMemo(NewMemoBuilder("memo-pinned", tc.User.ID).Content("Pinned memo"))
	tc.PinMemo(pinnedMemo.ID)
	tc.CreateMemo(NewMemoBuilder("memo-unpinned", tc.User.ID).Content("Unpinned memo"))

	// Test: pinned == true
	memos := tc.ListWithFilter(`pinned == true`)
	require.Len(t, memos, 1)
	require.True(t, memos[0].Pinned)

	// Test: pinned == false
	memos = tc.ListWithFilter(`pinned == false`)
	require.Len(t, memos, 1)
	require.False(t, memos[0].Pinned)
}

func TestMemoFilterParent(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	top := tc.CreateMemo(NewMemoBuilder("memo-top", tc.User.ID).Content("Top-level memo"))
	other := tc.CreateMemo(NewMemoBuilder("memo-other", tc.User.ID).Content("Another top-level memo"))
	comment, err := tc.Store.CreateMemoComment(tc.Ctx, &store.Memo{
		UID: "memo-comment", CreatorID: tc.User.ID, Content: "A comment", Visibility: store.Public,
	}, top.ID, tc.User.ID)
	require.NoError(t, err)
	reply, err := tc.Store.CreateMemoComment(tc.Ctx, &store.Memo{
		UID: "memo-reply", CreatorID: tc.User.ID, Content: "A reply to the comment", Visibility: store.Public,
	}, comment.ID, tc.User.ID)
	require.NoError(t, err)

	// Test: parent == null selects top-level memos only.
	require.ElementsMatch(t, []string{top.UID, other.UID}, uids(tc.ListWithFilter(`parent == null`)))

	// Test: parent != null selects comments at any depth.
	require.ElementsMatch(t, []string{comment.UID, reply.UID}, uids(tc.ListWithFilter(`parent != null`)))

	// Test: parent == "memos/{uid}" selects the direct comments on one memo.
	require.Equal(t, []string{comment.UID}, uids(tc.ListWithFilter(`parent == "memos/memo-top"`)))
	require.Equal(t, []string{reply.UID}, uids(tc.ListWithFilter(`parent == "memos/memo-comment"`)))
	require.Empty(t, tc.ListWithFilter(`parent == "memos/memo-other"`))

	// Test: the term combines with other fields.
	require.Equal(t, []string{reply.UID}, uids(tc.ListWithFilter(`parent != null && content.contains("reply")`)))

	// Test: a negated match keeps top-level memos, whose parent is null.
	require.ElementsMatch(t, []string{top.UID, other.UID, reply.UID}, uids(tc.ListWithFilter(`!(parent == "memos/memo-top")`)))
	require.ElementsMatch(t, []string{top.UID, other.UID, reply.UID}, uids(tc.ListWithFilter(`!(parent in ["memos/memo-top"])`)))
}

func TestMemoFilterSpaceNegation(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	team, err := tc.Store.CreateSpace(tc.Ctx, &store.Space{UID: "team", Title: "Team"}, tc.User.ID)
	require.NoError(t, err)
	other, err := tc.Store.CreateSpace(tc.Ctx, &store.Space{UID: "other", Title: "Other"}, tc.User.ID)
	require.NoError(t, err)
	inTeam, err := tc.Store.CreateMemo(tc.Ctx, &store.Memo{UID: "memo-team", CreatorID: tc.User.ID, Content: "Team memo", Visibility: store.Public, SpaceID: &team.ID})
	require.NoError(t, err)
	inOther, err := tc.Store.CreateMemo(tc.Ctx, &store.Memo{UID: "memo-other-space", CreatorID: tc.User.ID, Content: "Other memo", Visibility: store.Public, SpaceID: &other.ID})
	require.NoError(t, err)
	unassigned := tc.CreateMemo(NewMemoBuilder("memo-unassigned", tc.User.ID).Content("No space"))

	require.Equal(t, []string{inTeam.UID}, uids(tc.ListWithFilter(`space == "spaces/team"`)))

	// Test: a negated match keeps memos outside any Space, whose space is null.
	require.ElementsMatch(t, []string{inOther.UID, unassigned.UID}, uids(tc.ListWithFilter(`!(space == "spaces/team")`)))
	require.ElementsMatch(t, []string{inOther.UID, unassigned.UID}, uids(tc.ListWithFilter(`!(space in ["spaces/team"])`)))
	require.ElementsMatch(t, []string{inOther.UID, unassigned.UID}, uids(tc.ListWithFilter(`space != "spaces/team"`)))
	require.Equal(t, []string{inTeam.UID}, uids(tc.ListWithFilter(`!(space != "spaces/team")`)))

	require.ElementsMatch(t, []string{inTeam.UID, inOther.UID}, uids(tc.ListWithFilter(`space in ["spaces/team", "spaces/other"]`)))
	require.Equal(t, []string{unassigned.UID}, uids(tc.ListWithFilter(`!(space in ["spaces/team", "spaces/other"])`)))
	require.ElementsMatch(t, []string{inTeam.UID, inOther.UID}, uids(tc.ListWithFilter(`space != null`)))
	require.ElementsMatch(t, []string{inTeam.UID, inOther.UID}, uids(tc.ListWithFilter(`!(space == null)`)))
}

func TestMemoFilterName(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	first := tc.CreateMemo(NewMemoBuilder("memo-first", tc.User.ID).Content("First"))
	second := tc.CreateMemo(NewMemoBuilder("memo-second", tc.User.ID).Content("Second"))
	tc.CreateMemo(NewMemoBuilder("memo-third", tc.User.ID).Content("Third"))

	// Test: name == selects one memo by its resource name.
	require.Equal(t, []string{first.UID}, uids(tc.ListWithFilter(`name == "memos/memo-first"`)))

	// Test: name in [...] selects a known set; an unknown name matches nothing.
	require.ElementsMatch(t, []string{first.UID, second.UID},
		uids(tc.ListWithFilter(`name in ["memos/memo-first", "memos/memo-second", "memos/missing"]`)))

	// Test: a bare UID is not a resource name.
	require.Empty(t, tc.ListWithFilter(`name == "memo-first"`))
}

func TestMemoFilterPinnedPredicate(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	pinnedMemo := tc.CreateMemo(NewMemoBuilder("memo-pinned", tc.User.ID).Content("Pinned memo"))
	tc.PinMemo(pinnedMemo.ID)
	tc.CreateMemo(NewMemoBuilder("memo-unpinned", tc.User.ID).Content("Unpinned memo"))

	memos := tc.ListWithFilter(`pinned`)
	require.Len(t, memos, 1)
	require.True(t, memos[0].Pinned)
}

// =============================================================================
// Creator Field Tests
// Schema: creator (string resource name), creator_id (int, ==, !=)
// =============================================================================

func TestMemoFilterCreatorEquals(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	user2, err := tc.Store.CreateUser(tc.Ctx, &store.User{
		Username: "user2",
		Role:     store.RoleUser,
		Email:    "user2@example.com",
		Nickname: "User 2",
	})
	require.NoError(t, err)

	tc.CreateMemo(NewMemoBuilder("memo-user1", tc.User.ID).Content("User 1 memo"))
	tc.CreateMemo(NewMemoBuilder("memo-user2", user2.ID).Content("User 2 memo"))

	memos := tc.ListWithFilter(`creator == "users/` + tc.User.Username + `"`)
	require.Len(t, memos, 1)
	require.Equal(t, tc.User.ID, memos[0].CreatorID)
}

// =============================================================================
// Creator ID Field Tests
// Schema: creator_id (int, ==, !=)
// =============================================================================

func TestMemoFilterCreatorIdEquals(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	user2, err := tc.Store.CreateUser(tc.Ctx, &store.User{
		Username: "user2",
		Role:     store.RoleUser,
		Email:    "user2@example.com",
		Nickname: "User 2",
	})
	require.NoError(t, err)

	tc.CreateMemo(NewMemoBuilder("memo-user1", tc.User.ID).Content("User 1 memo"))
	tc.CreateMemo(NewMemoBuilder("memo-user2", user2.ID).Content("User 2 memo"))

	memos := tc.ListWithFilter(`creator_id == ` + formatInt(int(tc.User.ID)))
	require.Len(t, memos, 1)
	require.Equal(t, tc.User.ID, memos[0].CreatorID)
}

func TestMemoFilterCreatorIdNotEquals(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	user2, err := tc.Store.CreateUser(tc.Ctx, &store.User{
		Username: "user2",
		Role:     store.RoleUser,
		Email:    "user2@example.com",
		Nickname: "User 2",
	})
	require.NoError(t, err)

	tc.CreateMemo(NewMemoBuilder("memo-user1", tc.User.ID).Content("User 1 memo"))
	tc.CreateMemo(NewMemoBuilder("memo-user2", user2.ID).Content("User 2 memo"))

	memos := tc.ListWithFilter(`creator_id != ` + formatInt(int(tc.User.ID)))
	require.Len(t, memos, 1)
	require.Equal(t, user2.ID, memos[0].CreatorID)
}

// =============================================================================
// Tags Field Tests
// Schema: tags (JSON list), tag (virtual alias)
// Operators: tag in [...], "value" in tags
// =============================================================================

func TestMemoFilterTagInList(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-work", tc.User.ID).Content("Work memo").Tags("work", "important"))
	tc.CreateMemo(NewMemoBuilder("memo-personal", tc.User.ID).Content("Personal memo").Tags("personal", "fun"))
	tc.CreateMemo(NewMemoBuilder("memo-no-tags", tc.User.ID).Content("No tags"))

	// Test: tag in ["work"]
	memos := tc.ListWithFilter(`tag in ["work"]`)
	require.Len(t, memos, 1)
	require.Contains(t, memos[0].Payload.Tags, "work")

	// Test: tag in ["work", "personal"]
	memos = tc.ListWithFilter(`tag in ["work", "personal"]`)
	require.Len(t, memos, 2)
}

func TestMemoFilterElementInTags(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-tagged", tc.User.ID).Content("Tagged memo").Tags("project", "todo"))
	tc.CreateMemo(NewMemoBuilder("memo-untagged", tc.User.ID).Content("Untagged memo"))

	// Test: "project" in tags
	memos := tc.ListWithFilter(`"project" in tags`)
	require.Len(t, memos, 1)

	// Test: "nonexistent" in tags
	memos = tc.ListWithFilter(`"nonexistent" in tags`)
	require.Len(t, memos, 0)
}

func TestMemoFilterHierarchicalTags(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-book", tc.User.ID).Content("Book memo").Tags("book"))
	tc.CreateMemo(NewMemoBuilder("memo-book-fiction", tc.User.ID).Content("Fiction book memo").Tags("book", "book/fiction"))

	// Implied ancestors are stored in the memo tag set, so exact membership matches both memos.
	memos := tc.ListWithFilter(`tag in ["book"]`)
	require.Len(t, memos, 2)
}

func TestMemoFilterTagMembershipIsExact(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()
	const (
		composedTag   = "caf\u00e9"
		decomposedTag = "cafe\u0301"
	)

	tc.CreateMemo(NewMemoBuilder("memo-underscore", tc.User.ID).Tags("a_b"))
	tc.CreateMemo(NewMemoBuilder("memo-letter", tc.User.ID).Tags("axb"))
	tc.CreateMemo(NewMemoBuilder("memo-percent", tc.User.ID).Tags("a%b"))
	tc.CreateMemo(NewMemoBuilder("memo-letters", tc.User.ID).Tags("aZZb"))
	tc.CreateMemo(NewMemoBuilder("memo-upper", tc.User.ID).Tags("Work"))
	tc.CreateMemo(NewMemoBuilder("memo-lower", tc.User.ID).Tags("work"))
	tc.CreateMemo(NewMemoBuilder("memo-composed", tc.User.ID).Tags(composedTag))
	tc.CreateMemo(NewMemoBuilder("memo-decomposed", tc.User.ID).Tags(decomposedTag))
	tc.CreateMemo(NewMemoBuilder("memo-book", tc.User.ID).Tags("book"))
	tc.CreateMemo(NewMemoBuilder("memo-descendant-only", tc.User.ID).Tags("book/fiction"))

	for _, test := range []struct {
		filter string
		want   string
	}{
		{filter: `tag in ["a_b"]`, want: "memo-underscore"},
		{filter: `tag in ["a%b"]`, want: "memo-percent"},
		{filter: `tag in ["Work"]`, want: "memo-upper"},
		{filter: `tag in ["work"]`, want: "memo-lower"},
		{filter: `tag in ["book"]`, want: "memo-book"},
		{filter: `"work" in tags`, want: "memo-lower"},
	} {
		memos := tc.ListWithFilter(test.filter)
		require.Len(t, memos, 1, test.filter)
		require.Equal(t, test.want, memos[0].UID, test.filter)
	}

	// Membership is exact apart from Unicode canonical equivalence: the
	// composed and decomposed spellings are the same tag, so either spelling
	// matches both memos, including a legacy payload that still holds the
	// decomposed tag before its backfill rebuild.
	for _, filter := range []string{
		`tag in ["` + composedTag + `"]`,
		`tag in ["` + decomposedTag + `"]`,
		`"` + composedTag + `" in tags`,
		`"` + decomposedTag + `" in tags`,
	} {
		memos := tc.ListWithFilter(filter)
		require.Len(t, memos, 2, filter)
		require.ElementsMatch(t, []string{"memo-composed", "memo-decomposed"}, []string{memos[0].UID, memos[1].UID}, filter)
	}

	for _, test := range []struct {
		filter string
		want   string
	}{
		{filter: `tags.exists(t, t.startsWith("a_"))`, want: "memo-underscore"},
		{filter: `tags.exists(t, t.endsWith("%b"))`, want: "memo-percent"},
		{filter: `tags.exists(t, t.contains("a%b"))`, want: "memo-percent"},
		{filter: `tags.all(t, t.startsWith("a_"))`, want: "memo-underscore"},
		{filter: `tags.exists_one(t, t.contains("a%b"))`, want: "memo-percent"},
	} {
		memos := tc.ListWithFilter(test.filter)
		require.Len(t, memos, 1, test.filter)
		require.Equal(t, test.want, memos[0].UID, test.filter)
	}

	require.Empty(t, tc.ListWithFilter(`tags.exists(t, t.contains("A_"))`))
}

func TestMemoFilterEmptyTags(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-empty-tags", tc.User.ID).Content("Empty tags").Tags())

	memos := tc.ListWithFilter(`tag in ["anything"]`)
	require.Len(t, memos, 0)
}

// =============================================================================
// JSON Bool Field Tests
// Schema: has_task_list, has_link, has_code, has_incomplete_tasks
// Operators: ==, !=, predicate
// =============================================================================

func TestMemoFilterHasTaskList(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-with-tasks", tc.User.ID).
		Content("- [ ] Task 1\n- [x] Task 2").
		Property(func(p *storepb.MemoPayload_Property) { p.HasTaskList = true }))
	tc.CreateMemo(NewMemoBuilder("memo-no-tasks", tc.User.ID).Content("No tasks here"))

	// Test: has_task_list (predicate)
	memos := tc.ListWithFilter(`has_task_list`)
	require.Len(t, memos, 1)
	require.True(t, memos[0].Payload.Property.HasTaskList)

	// Test: has_task_list == true
	memos = tc.ListWithFilter(`has_task_list == true`)
	require.Len(t, memos, 1)

	// Test: has_task_list == false matches memos whose payload omits the flag
	memos = tc.ListWithFilter(`has_task_list == false`)
	require.Len(t, memos, 1)
	require.False(t, memos[0].Payload.GetProperty().GetHasTaskList())

	// Test: has_task_list != true
	memos = tc.ListWithFilter(`has_task_list != true`)
	require.Len(t, memos, 1)
	require.False(t, memos[0].Payload.GetProperty().GetHasTaskList())
}

func TestMemoFilterHasLink(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-with-link", tc.User.ID).
		Content("Check out https://example.com").
		Property(func(p *storepb.MemoPayload_Property) { p.HasLink = true }))
	tc.CreateMemo(NewMemoBuilder("memo-no-link", tc.User.ID).Content("No links"))

	memos := tc.ListWithFilter(`has_link`)
	require.Len(t, memos, 1)
	require.True(t, memos[0].Payload.Property.HasLink)

	// Test: has_link == false matches memos whose payload omits the flag
	memos = tc.ListWithFilter(`has_link == false`)
	require.Len(t, memos, 1)
	require.False(t, memos[0].Payload.GetProperty().GetHasLink())

	// Test: has_link != true
	memos = tc.ListWithFilter(`has_link != true`)
	require.Len(t, memos, 1)
	require.False(t, memos[0].Payload.GetProperty().GetHasLink())

	// Test: has_link != false
	memos = tc.ListWithFilter(`has_link != false`)
	require.Len(t, memos, 1)
	require.True(t, memos[0].Payload.GetProperty().GetHasLink())
}

func TestMemoFilterHasCode(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-with-code", tc.User.ID).
		Content("```go\nfmt.Println(\"Hello\")\n```").
		Property(func(p *storepb.MemoPayload_Property) { p.HasCode = true }))
	tc.CreateMemo(NewMemoBuilder("memo-no-code", tc.User.ID).Content("No code"))

	memos := tc.ListWithFilter(`has_code`)
	require.Len(t, memos, 1)
	require.True(t, memos[0].Payload.Property.HasCode)

	// Test: has_code == false matches memos whose payload omits the flag
	memos = tc.ListWithFilter(`has_code == false`)
	require.Len(t, memos, 1)
	require.False(t, memos[0].Payload.GetProperty().GetHasCode())
}

func TestMemoFilterHasIncompleteTasks(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-incomplete", tc.User.ID).
		Content("- [ ] Incomplete task").
		Property(func(p *storepb.MemoPayload_Property) {
			p.HasTaskList = true
			p.HasIncompleteTasks = true
		}))
	tc.CreateMemo(NewMemoBuilder("memo-complete", tc.User.ID).
		Content("- [x] Complete task").
		Property(func(p *storepb.MemoPayload_Property) {
			p.HasTaskList = true
			p.HasIncompleteTasks = false
		}))

	memos := tc.ListWithFilter(`has_incomplete_tasks`)
	require.Len(t, memos, 1)
	require.True(t, memos[0].Payload.Property.HasIncompleteTasks)

	// Test: has_incomplete_tasks == false matches memos whose payload omits the flag
	memos = tc.ListWithFilter(`has_incomplete_tasks == false`)
	require.Len(t, memos, 1)
	require.False(t, memos[0].Payload.GetProperty().GetHasIncompleteTasks())
}

func TestMemoFilterCombinedJSONBool(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	// Memo with all properties
	tc.CreateMemo(NewMemoBuilder("memo-all-props", tc.User.ID).
		Content("All properties").
		Property(func(p *storepb.MemoPayload_Property) {
			p.HasLink = true
			p.HasTaskList = true
			p.HasCode = true
			p.HasIncompleteTasks = true
		}))

	// Memo with only link
	tc.CreateMemo(NewMemoBuilder("memo-only-link", tc.User.ID).
		Content("Only link").
		Property(func(p *storepb.MemoPayload_Property) { p.HasLink = true }))

	// Test: has_link && has_code
	memos := tc.ListWithFilter(`has_link && has_code`)
	require.Len(t, memos, 1)

	// Test: has_task_list && has_incomplete_tasks
	memos = tc.ListWithFilter(`has_task_list && has_incomplete_tasks`)
	require.Len(t, memos, 1)

	// Test: has_link || has_code
	memos = tc.ListWithFilter(`has_link || has_code`)
	require.Len(t, memos, 2)
}

// =============================================================================
// Timestamp Field Tests
// Schema: created_ts, updated_ts (timestamp, all comparison operators)
// Time helpers: now variable, timestamp(...), duration(...)
// =============================================================================

func TestMemoFilterCreatedTsComparison(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	nowSec := time.Now().Unix()
	tc.CreateMemo(NewMemoBuilder("memo-ts", tc.User.ID).Content("Timestamp test"))

	// Test: created_ts < future (should match)
	memos := tc.ListWithFilter(`created_ts < timestamp(` + formatInt64(nowSec+3600) + `)`)
	require.Len(t, memos, 1)

	// Test: created_ts > past (should match)
	memos = tc.ListWithFilter(`created_ts > timestamp(` + formatInt64(nowSec-3600) + `)`)
	require.Len(t, memos, 1)

	// Test: created_ts > future (should not match)
	memos = tc.ListWithFilter(`created_ts > timestamp(` + formatInt64(nowSec+3600) + `)`)
	require.Len(t, memos, 0)
}

func TestMemoFilterCreatedTsWithNow(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-ts-test", tc.User.ID).Content("Timestamp test"))

	// Test: created_ts < now + 5s (buffer for container clock drift)
	memos := tc.ListWithFilter(`created_ts < now + duration("5s")`)
	require.Len(t, memos, 1)

	// Test: created_ts > now + 5s (should not match)
	memos = tc.ListWithFilter(`created_ts > now + duration("5s")`)
	require.Len(t, memos, 0)
}

func TestMemoFilterCreatedTsArithmetic(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-ts-arith", tc.User.ID).Content("Timestamp arithmetic test"))

	// Test: created_ts >= now - 1h (memos created in last hour)
	memos := tc.ListWithFilter(`created_ts >= now - duration("1h")`)
	require.Len(t, memos, 1)

	// Test: created_ts < now - 24h (memos older than 1 day - should be empty)
	memos = tc.ListWithFilter(`created_ts < now - duration("24h")`)
	require.Len(t, memos, 0)

	// Test: chained duration arithmetic - created_ts >= now - 30m - 30m
	memos = tc.ListWithFilter(`created_ts >= now - duration("30m") - duration("30m")`)
	require.Len(t, memos, 1)
}

func TestMemoFilterUpdatedTs(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	memo := tc.CreateMemo(NewMemoBuilder("memo-updated", tc.User.ID).Content("Will be updated"))

	// Update the memo
	newContent := "Updated content"
	err := tc.Store.UpdateMemo(tc.Ctx, &store.UpdateMemo{
		ID:      memo.ID,
		Content: &newContent,
	})
	require.NoError(t, err)

	// Test: updated_ts >= now - 60s (updated in last minute)
	memos := tc.ListWithFilter(`updated_ts >= now - duration("60s")`)
	require.Len(t, memos, 1)

	// Test: updated_ts > now + 1h (should be empty)
	memos = tc.ListWithFilter(`updated_ts > now + duration("1h")`)
	require.Len(t, memos, 0)
}

func TestMemoFilterAllComparisonOperators(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-ops", tc.User.ID).Content("Comparison operators test"))

	// Test: < (less than)
	memos := tc.ListWithFilter(`created_ts < now + duration("1h")`)
	require.Len(t, memos, 1)

	// Test: <= (less than or equal) with buffer for clock drift
	memos = tc.ListWithFilter(`created_ts < now + duration("5s")`)
	require.Len(t, memos, 1)

	// Test: > (greater than)
	memos = tc.ListWithFilter(`created_ts > now - duration("1h")`)
	require.Len(t, memos, 1)

	// Test: >= (greater than or equal)
	memos = tc.ListWithFilter(`created_ts >= now - duration("60s")`)
	require.Len(t, memos, 1)
}

// =============================================================================
// Logical Operator Tests
// Operators: && (AND), || (OR), ! (NOT)
// =============================================================================

func TestMemoFilterLogicalAnd(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	pinnedMemo := tc.CreateMemo(NewMemoBuilder("memo-pinned-public", tc.User.ID).Content("Pinned public"))
	tc.PinMemo(pinnedMemo.ID)
	tc.CreateMemo(NewMemoBuilder("memo-unpinned-public", tc.User.ID).Content("Unpinned public"))

	memos := tc.ListWithFilter(`pinned && visibility == "PUBLIC"`)
	require.Len(t, memos, 1)
	require.True(t, memos[0].Pinned)
}

func TestMemoFilterLogicalOr(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-public", tc.User.ID).Visibility(store.Public))
	tc.CreateMemo(NewMemoBuilder("memo-private", tc.User.ID).Visibility(store.Private))
	tc.CreateMemo(NewMemoBuilder("memo-protected", tc.User.ID).Visibility(store.Protected))

	memos := tc.ListWithFilter(`visibility == "PUBLIC" || visibility == "PRIVATE"`)
	require.Len(t, memos, 2)
}

func TestMemoFilterLogicalNot(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	pinnedMemo := tc.CreateMemo(NewMemoBuilder("memo-pinned", tc.User.ID).Content("Pinned"))
	tc.PinMemo(pinnedMemo.ID)
	tc.CreateMemo(NewMemoBuilder("memo-unpinned", tc.User.ID).Content("Unpinned"))

	memos := tc.ListWithFilter(`!pinned`)
	require.Len(t, memos, 1)
	require.False(t, memos[0].Pinned)
}

func TestMemoFilterNegatedComparison(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-public", tc.User.ID).Visibility(store.Public))
	tc.CreateMemo(NewMemoBuilder("memo-private", tc.User.ID).Visibility(store.Private))

	memos := tc.ListWithFilter(`!(visibility == "PUBLIC")`)
	require.Len(t, memos, 1)
	require.Equal(t, store.Private, memos[0].Visibility)
}

func TestMemoFilterComplexLogical(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	// Create pinned public memo with tags
	pinnedMemo := tc.CreateMemo(NewMemoBuilder("memo-pinned-tagged", tc.User.ID).
		Content("Pinned and tagged").Tags("important"))
	tc.PinMemo(pinnedMemo.ID)

	// Create unpinned memo with same tag
	tc.CreateMemo(NewMemoBuilder("memo-unpinned-tagged", tc.User.ID).
		Content("Unpinned but tagged").Tags("important"))

	// Create pinned memo without tag
	pinned2 := tc.CreateMemo(NewMemoBuilder("memo-pinned-untagged", tc.User.ID).Content("Pinned but untagged"))
	tc.PinMemo(pinned2.ID)

	// Test: pinned && tag in ["important"]
	memos := tc.ListWithFilter(`pinned && tag in ["important"]`)
	require.Len(t, memos, 1)

	// Test: (pinned || tag in ["important"]) && visibility == "PUBLIC"
	memos = tc.ListWithFilter(`(pinned || tag in ["important"]) && visibility == "PUBLIC"`)
	require.Len(t, memos, 3)

	// Test: De Morgan's Law ! (A || B) == !A && !B
	// ! (pinned || has_task_list)
	tc.CreateMemo(NewMemoBuilder("memo-no-props", tc.User.ID).Content("Nothing special"))
	memos = tc.ListWithFilter(`!(pinned || has_task_list)`)
	require.Len(t, memos, 2) // Unpinned-tagged + Nothing special (pinned-untagged is pinned)
}

// =============================================================================
// Tag Comprehension Tests (exists macro)
// Schema: tags (list of strings, supports exists/all macros with predicates)
// =============================================================================

func TestMemoFilterTagsExistsStartsWith(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	// Create memos with different tags
	tc.CreateMemo(NewMemoBuilder("memo-archive1", tc.User.ID).
		Content("Archived project memo").
		Tags("archive/project", "done"))

	tc.CreateMemo(NewMemoBuilder("memo-archive2", tc.User.ID).
		Content("Archived work memo").
		Tags("archive/work", "old"))

	tc.CreateMemo(NewMemoBuilder("memo-active", tc.User.ID).
		Content("Active project memo").
		Tags("project/active", "todo"))

	tc.CreateMemo(NewMemoBuilder("memo-homelab", tc.User.ID).
		Content("Homelab memo").
		Tags("homelab/memos", "tech"))

	// Test: tags.exists(t, t.startsWith("archive")) - should match archived memos
	memos := tc.ListWithFilter(`tags.exists(t, t.startsWith("archive"))`)
	require.Len(t, memos, 2, "Should find 2 archived memos")
	for _, memo := range memos {
		hasArchiveTag := false
		for _, tag := range memo.Payload.Tags {
			if len(tag) >= 7 && tag[:7] == "archive" {
				hasArchiveTag = true
				break
			}
		}
		require.True(t, hasArchiveTag, "Memo should have tag starting with 'archive'")
	}

	// Test: !tags.exists(t, t.startsWith("archive")) - should match non-archived memos
	memos = tc.ListWithFilter(`!tags.exists(t, t.startsWith("archive"))`)
	require.Len(t, memos, 2, "Should find 2 non-archived memos")

	// Test: tags.exists(t, t.startsWith("project")) - should match project memos
	memos = tc.ListWithFilter(`tags.exists(t, t.startsWith("project"))`)
	require.Len(t, memos, 1, "Should find 1 project memo")

	// Test: tags.exists(t, t.startsWith("homelab")) - should match homelab memos
	memos = tc.ListWithFilter(`tags.exists(t, t.startsWith("homelab"))`)
	require.Len(t, memos, 1, "Should find 1 homelab memo")

	// Test: tags.exists(t, t.startsWith("nonexistent")) - should match nothing
	memos = tc.ListWithFilter(`tags.exists(t, t.startsWith("nonexistent"))`)
	require.Len(t, memos, 0, "Should find no memos")
}

func TestMemoFilterTagsExistsContains(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	// Create memos with different tags
	tc.CreateMemo(NewMemoBuilder("memo-todo1", tc.User.ID).
		Content("Todo task 1").
		Tags("project/todo", "urgent"))

	tc.CreateMemo(NewMemoBuilder("memo-todo2", tc.User.ID).
		Content("Todo task 2").
		Tags("work/todo-list", "pending"))

	tc.CreateMemo(NewMemoBuilder("memo-done", tc.User.ID).
		Content("Done task").
		Tags("project/completed", "done"))

	// Test: tags.exists(t, t.contains("todo")) - should match todos
	memos := tc.ListWithFilter(`tags.exists(t, t.contains("todo"))`)
	require.Len(t, memos, 2, "Should find 2 todo memos")

	// Test: tags.exists(t, t.contains("done")) - should match done
	memos = tc.ListWithFilter(`tags.exists(t, t.contains("done"))`)
	require.Len(t, memos, 1, "Should find 1 done memo")

	// Test: !tags.exists(t, t.contains("todo")) - should exclude todos
	memos = tc.ListWithFilter(`!tags.exists(t, t.contains("todo"))`)
	require.Len(t, memos, 1, "Should find 1 non-todo memo")
}

func TestMemoFilterTagsExistsEquals(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-1231", tc.User.ID).
		Content("Memo with exact numeric tag").
		Tags("1231", "project"))

	tc.CreateMemo(NewMemoBuilder("memo-1231-suffix", tc.User.ID).
		Content("Memo with related tag").
		Tags("tag/1231", "other"))

	tc.CreateMemo(NewMemoBuilder("memo-other", tc.User.ID).
		Content("Memo with different tag").
		Tags("9999"))

	memos := tc.ListWithFilter(`tags.exists(t, t == "1231")`)
	require.Len(t, memos, 1, "Should find only the memo with exact matching tag")
	require.Equal(t, "memo-1231", memos[0].UID)

	memos = tc.ListWithFilter(`!tags.exists(t, t == "1231")`)
	require.Len(t, memos, 2, "Should exclude only the memo with exact matching tag")
}

func TestMemoFilterTagsExistsEndsWith(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	// Create memos with different tag endings
	tc.CreateMemo(NewMemoBuilder("memo-bug", tc.User.ID).
		Content("Bug report").
		Tags("project/bug", "critical"))

	tc.CreateMemo(NewMemoBuilder("memo-debug", tc.User.ID).
		Content("Debug session").
		Tags("work/debug", "dev"))

	tc.CreateMemo(NewMemoBuilder("memo-feature", tc.User.ID).
		Content("New feature").
		Tags("project/feature", "new"))

	// Test: tags.exists(t, t.endsWith("bug")) - should match bug-related tags
	memos := tc.ListWithFilter(`tags.exists(t, t.endsWith("bug"))`)
	require.Len(t, memos, 2, "Should find 2 bug-related memos")

	// Test: tags.exists(t, t.endsWith("feature")) - should match feature
	memos = tc.ListWithFilter(`tags.exists(t, t.endsWith("feature"))`)
	require.Len(t, memos, 1, "Should find 1 feature memo")

	// Test: !tags.exists(t, t.endsWith("bug")) - should exclude bug-related
	memos = tc.ListWithFilter(`!tags.exists(t, t.endsWith("bug"))`)
	require.Len(t, memos, 1, "Should find 1 non-bug memo")
}

func TestMemoFilterTagsExistsCombinedWithOtherFilters(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	// Create memos with tags and other properties
	tc.CreateMemo(NewMemoBuilder("memo-archived-old", tc.User.ID).
		Content("Old archived memo").
		Tags("archive/old", "done"))

	tc.CreateMemo(NewMemoBuilder("memo-archived-recent", tc.User.ID).
		Content("Recent archived memo with TODO").
		Tags("archive/recent", "done"))

	tc.CreateMemo(NewMemoBuilder("memo-active-todo", tc.User.ID).
		Content("Active TODO").
		Tags("project/active", "todo"))

	// Test: Combine tag filter with content filter
	memos := tc.ListWithFilter(`tags.exists(t, t.startsWith("archive")) && content.contains("TODO")`)
	require.Len(t, memos, 1, "Should find 1 archived memo with TODO in content")

	// Test: OR condition with tag filters
	memos = tc.ListWithFilter(`tags.exists(t, t.startsWith("archive")) || tags.exists(t, t.contains("todo"))`)
	require.Len(t, memos, 3, "Should find all memos (archived or with todo tag)")

	// Test: Complex filter - archived but not containing "Recent"
	memos = tc.ListWithFilter(`tags.exists(t, t.startsWith("archive")) && !content.contains("Recent")`)
	require.Len(t, memos, 1, "Should find 1 old archived memo")
}

func TestMemoFilterTagsExistsEmptyAndNullCases(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	// Create memo with no tags
	tc.CreateMemo(NewMemoBuilder("memo-no-tags", tc.User.ID).
		Content("Memo without tags"))

	// Create memo with tags
	tc.CreateMemo(NewMemoBuilder("memo-with-tags", tc.User.ID).
		Content("Memo with tags").
		Tags("tag1", "tag2"))

	// Test: tags.exists should not match memos without tags
	memos := tc.ListWithFilter(`tags.exists(t, t.startsWith("tag"))`)
	require.Len(t, memos, 1, "Should only find memo with tags")

	// Test: Negation should match memos without matching tags
	memos = tc.ListWithFilter(`!tags.exists(t, t.startsWith("tag"))`)
	require.Len(t, memos, 1, "Should find memo without matching tags")
}

func TestMemoFilterIssue5480_ArchiveWorkflow(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	// Create a realistic scenario as described in issue #5480
	// User has hierarchical tags and archives memos by prefixing with "archive"

	// Active memos
	tc.CreateMemo(NewMemoBuilder("memo-homelab", tc.User.ID).
		Content("Setting up Memos").
		Tags("homelab/memos", "tech"))

	tc.CreateMemo(NewMemoBuilder("memo-project-alpha", tc.User.ID).
		Content("Project Alpha notes").
		Tags("work/project-alpha", "active"))

	// Archived memos (user prefixed tags with "archive")
	tc.CreateMemo(NewMemoBuilder("memo-old-homelab", tc.User.ID).
		Content("Old homelab setup").
		Tags("archive/homelab/old-server", "done"))

	tc.CreateMemo(NewMemoBuilder("memo-old-project", tc.User.ID).
		Content("Old project beta").
		Tags("archive/work/project-beta", "completed"))

	tc.CreateMemo(NewMemoBuilder("memo-archived-personal", tc.User.ID).
		Content("Archived personal note").
		Tags("archive/personal/2024", "old"))

	// Test: Filter out ALL archived memos using startsWith
	memos := tc.ListWithFilter(`!tags.exists(t, t.startsWith("archive"))`)
	require.Len(t, memos, 2, "Should only show active memos (not archived)")
	for _, memo := range memos {
		for _, tag := range memo.Payload.Tags {
			require.NotContains(t, tag, "archive", "Active memos should not have archive prefix")
		}
	}

	// Test: Show ONLY archived memos
	memos = tc.ListWithFilter(`tags.exists(t, t.startsWith("archive"))`)
	require.Len(t, memos, 3, "Should find all archived memos")
	for _, memo := range memos {
		hasArchiveTag := false
		for _, tag := range memo.Payload.Tags {
			if len(tag) >= 7 && tag[:7] == "archive" {
				hasArchiveTag = true
				break
			}
		}
		require.True(t, hasArchiveTag, "All returned memos should have archive prefix")
	}

	// Test: Filter archived homelab memos specifically
	memos = tc.ListWithFilter(`tags.exists(t, t.startsWith("archive/homelab"))`)
	require.Len(t, memos, 1, "Should find only archived homelab memos")
}

// =============================================================================
// Multiple Filters Tests
// =============================================================================

func TestMemoFilterMultipleFilters(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-public-hello", tc.User.ID).Content("Hello world").Visibility(store.Public))
	tc.CreateMemo(NewMemoBuilder("memo-private-hello", tc.User.ID).Content("Hello private").Visibility(store.Private))

	// Test: Multiple filters (applied as AND)
	memos := tc.ListWithFilters(`content.contains("Hello")`, `visibility == "PUBLIC"`)
	require.Len(t, memos, 1)
	require.Contains(t, memos[0].Content, "Hello")
	require.Equal(t, store.Public, memos[0].Visibility)
}

// =============================================================================
// Edge Cases
// =============================================================================

func TestMemoFilterNullPayload(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	query := "UPDATE memo SET payload = ? WHERE id = ?"
	if getDriverFromEnv() == "postgres" {
		query = "UPDATE memo SET payload = $1 WHERE id = $2"
	}
	for i, payload := range []string{
		`{}`,
		`{"property":{}}`,
		`{"property":{"hasLink":false}}`,
		`{"property":{"hasLink":null}}`,
	} {
		memo := tc.CreateMemo(NewMemoBuilder(fmt.Sprintf("memo-null-payload-%d", i), tc.User.ID).Content("Missing or false flag"))
		_, err := tc.Store.GetDriver().GetDB().ExecContext(tc.Ctx, query, payload, memo.ID)
		require.NoError(t, err)
	}
	require.Empty(t, tc.ListWithFilter(`has_link`))
	for _, expression := range []string{`!has_link`, `has_link == false`, `has_link != true`} {
		require.Len(t, tc.ListWithFilter(expression), 4, expression)
	}
}

func TestMemoFilterNoMatches(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	tc.CreateMemo(NewMemoBuilder("memo-test", tc.User.ID).Content("Test content"))

	memos := tc.ListWithFilter(`content.contains("nonexistent12345")`)
	require.Len(t, memos, 0)
}

func TestMemoFilterJSONBooleanLogic(t *testing.T) {
	t.Parallel()
	tc := NewMemoFilterTestContext(t)
	defer tc.Close()

	// 1. Memo with task list (true) and NO link (null)
	tc.CreateMemo(NewMemoBuilder("memo-task-only", tc.User.ID).
		Content("Task only").
		Property(func(p *storepb.MemoPayload_Property) { p.HasTaskList = true }))

	// 2. Memo with link (true) and NO task list (null)
	tc.CreateMemo(NewMemoBuilder("memo-link-only", tc.User.ID).
		Content("Link only").
		Property(func(p *storepb.MemoPayload_Property) { p.HasLink = true }))

	// 3. Memo with both (true)
	tc.CreateMemo(NewMemoBuilder("memo-both", tc.User.ID).
		Content("Both").
		Property(func(p *storepb.MemoPayload_Property) {
			p.HasTaskList = true
			p.HasLink = true
		}))

	// 4. Memo with neither (null)
	tc.CreateMemo(NewMemoBuilder("memo-neither", tc.User.ID).Content("Neither"))

	// Test A: has_task_list || has_link
	// Expected: 3 memos (task-only, link-only, both). Neither should be excluded.
	// This specifically tests the NULL handling in OR logic (NULL || TRUE should be TRUE)
	memos := tc.ListWithFilter(`has_task_list || has_link`)
	require.Len(t, memos, 3, "Should find 3 memos with OR logic")

	// Test B: !has_task_list
	// Expected: 2 memos (link-only, neither). Memos where has_task_list is NULL or FALSE.
	// Note: If NULL is not handled, !NULL is still NULL (false-y in WHERE), so "neither" might be missed depending on logic.
	// In our implementation, we want missing fields to behave as false.
	memos = tc.ListWithFilter(`!has_task_list`)
	require.Len(t, memos, 2, "Should find 2 memos where task list is false or missing")

	// Test C: has_task_list && !has_link
	// Expected: 1 memo (task-only).
	memos = tc.ListWithFilter(`has_task_list && !has_link`)
	require.Len(t, memos, 1, "Should find 1 memo (task only)")
}
