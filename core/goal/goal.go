// Package goal contains business rules for daily goal tracking.
package goal

import (
	"sort"
	"strings"
	"time"

	"github.com/pkg/errors"
)

const (
	// DateLayout is the YYYY-MM-DD local calendar date format used for goal completions.
	DateLayout = "2006-01-02"
	// MaxTitleLength is the maximum character count allowed for a goal title.
	MaxTitleLength = 200
)

// Stats summarizes completion streaks and counts for a single goal.
type Stats struct {
	CurrentStreak    int32
	LongestStreak    int32
	TotalCompletions int32
}

// NormalizeTitle trims surrounding whitespace and validates a goal title.
func NormalizeTitle(raw string) (string, error) {
	title := strings.TrimSpace(raw)
	if title == "" {
		return "", errors.New("goal title is required")
	}
	if len([]rune(title)) > MaxTitleLength {
		return "", errors.Errorf("goal title must be at most %d characters", MaxTitleLength)
	}
	return title, nil
}

// ParseDate validates and parses a strict YYYY-MM-DD calendar date.
func ParseDate(raw string) (time.Time, error) {
	if len(raw) != len(DateLayout) {
		return time.Time{}, errors.Errorf("invalid date %q: expected YYYY-MM-DD", raw)
	}
	t, err := time.Parse(DateLayout, raw)
	if err != nil {
		return time.Time{}, errors.Wrapf(err, "invalid date %q", raw)
	}
	return t.UTC(), nil
}

// ComputeStats computes current streak, longest streak, and total completions
// from a list of completion dates (YYYY-MM-DD) relative to refDate.
// Duplicate or invalid dates are ignored. Current streak counts consecutive days
// ending on refDate, or on refDate-1 day if refDate is not yet completed.
func ComputeStats(dates []string, refDate time.Time) Stats {
	if len(dates) == 0 {
		return Stats{}
	}

	unique := make(map[string]time.Time, len(dates))
	for _, raw := range dates {
		if _, exists := unique[raw]; exists {
			continue
		}
		t, err := ParseDate(raw)
		if err != nil {
			continue
		}
		unique[raw] = t
	}
	if len(unique) == 0 {
		return Stats{}
	}

	sorted := make([]time.Time, 0, len(unique))
	for _, t := range unique {
		sorted = append(sorted, t)
	}
	sort.Slice(sorted, func(i, j int) bool {
		return sorted[i].Before(sorted[j])
	})

	var longest int32 = 1
	var run int32 = 1
	for i := 1; i < len(sorted); i++ {
		if isNextDay(sorted[i-1], sorted[i]) {
			run++
		} else {
			run = 1
		}
		if run > longest {
			longest = run
		}
	}

	ref := time.Date(refDate.Year(), refDate.Month(), refDate.Day(), 0, 0, 0, 0, time.UTC)
	anchor := ref
	if _, ok := unique[anchor.Format(DateLayout)]; !ok {
		anchor = ref.AddDate(0, 0, -1)
	}

	var current int32
	for cursor := anchor; ; cursor = cursor.AddDate(0, 0, -1) {
		if _, ok := unique[cursor.Format(DateLayout)]; !ok {
			break
		}
		current++
	}

	return Stats{
		CurrentStreak:    current,
		LongestStreak:    longest,
		TotalCompletions: int32(len(unique)),
	}
}

func isNextDay(prev, next time.Time) bool {
	return prev.AddDate(0, 0, 1).Equal(next)
}
