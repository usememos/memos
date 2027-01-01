package goal

import (
	"testing"
	"time"
)

func TestNormalizeTitle(t *testing.T) {
	got, err := NormalizeTitle("  Read 20 pages  ")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if got != "Read 20 pages" {
		t.Fatalf("got %q, want %q", got, "Read 20 pages")
	}

	if _, err := NormalizeTitle("   "); err == nil {
		t.Fatal("expected error for blank title")
	}

	tooLong := make([]rune, MaxTitleLength+1)
	for i := range tooLong {
		tooLong[i] = 'a'
	}
	if _, err := NormalizeTitle(string(tooLong)); err == nil {
		t.Fatal("expected error for oversized title")
	}
}

func TestParseDate(t *testing.T) {
	if _, err := ParseDate("2026-12-31"); err != nil {
		t.Fatalf("expected valid date, got error: %v", err)
	}
	for _, invalid := range []string{"", "2026-1-1", "2026-13-01", "2026-02-30", "not-a-date"} {
		if _, err := ParseDate(invalid); err == nil {
			t.Fatalf("expected error for %q", invalid)
		}
	}
}

func TestComputeStats(t *testing.T) {
	ref := time.Date(2026, 12, 31, 0, 0, 0, 0, time.UTC)

	tests := []struct {
		name  string
		dates []string
		want  Stats
	}{
		{
			name:  "empty",
			dates: nil,
			want:  Stats{},
		},
		{
			name:  "active streak ending today",
			dates: []string{"2026-12-29", "2026-12-30", "2026-12-31"},
			want:  Stats{CurrentStreak: 3, LongestStreak: 3, TotalCompletions: 3},
		},
		{
			name:  "active streak ending yesterday",
			dates: []string{"2026-12-28", "2026-12-29", "2026-12-30"},
			want:  Stats{CurrentStreak: 3, LongestStreak: 3, TotalCompletions: 3},
		},
		{
			name:  "broken streak keeps longest",
			dates: []string{"2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-29", "2026-12-31"},
			want:  Stats{CurrentStreak: 1, LongestStreak: 4, TotalCompletions: 6},
		},
		{
			name:  "deduplicates and ignores invalid",
			dates: []string{"2026-12-30", "2026-12-30", "bad", "2026-12-31"},
			want:  Stats{CurrentStreak: 2, LongestStreak: 2, TotalCompletions: 2},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ComputeStats(tc.dates, ref)
			if got != tc.want {
				t.Fatalf("ComputeStats() = %+v, want %+v", got, tc.want)
			}
		})
	}
}
