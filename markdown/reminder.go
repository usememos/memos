package markdown

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

// dueTimePattern matches a reminder token: `!due(YYYY-MM-DD)` or
// `!due(YYYY-MM-DD:HH:MM)`.
var dueTimePattern = regexp.MustCompile(`!due\((\d{4})-(\d{2})-(\d{2})(?::(\d{2}):(\d{2}))?\)`)

// inlineCodePattern matches a backtick code span on one line.
var inlineCodePattern = regexp.MustCompile("(`+)[^`\n]*?(`+)")

// ExtractDueTime returns the due time, in unix seconds, of the first valid
// `!due(...)` token in content, outside fenced code blocks and code spans.
// Times are UTC: a date alone is due at 23:59:59 that day, and a date with a
// time at that minute. A token that names no real date or time, such as
// `!due(2026-02-30)` or a date in year 0000, is skipped. ok is false when no valid token is found.
func ExtractDueTime(content string) (dueTime int64, ok bool) {
	if !strings.Contains(content, "!due(") {
		return 0, false
	}
	for _, match := range dueTimePattern.FindAllStringSubmatch(stripCode(content), -1) {
		if t, valid := parseDueTimeMatch(match); valid {
			return t.Unix(), true
		}
	}
	return 0, false
}

// stripCode blanks fenced code blocks and code spans, where a `!due(...)`
// token is text, not a reminder.
func stripCode(content string) string {
	lines := strings.Split(content, "\n")
	fence := ""
	for i, line := range lines {
		trimmed := strings.TrimLeft(line, " \t")
		if fence != "" {
			if strings.HasPrefix(trimmed, fence) && strings.Trim(trimmed, fence[:1]+" \t") == "" {
				fence = ""
			}
			lines[i] = ""
			continue
		}
		if marker := fenceMarker(trimmed); marker != "" {
			fence = marker
			lines[i] = ""
			continue
		}
		lines[i] = inlineCodePattern.ReplaceAllString(line, "")
	}
	return strings.Join(lines, "\n")
}

// fenceMarker returns the run of three or more backticks or tildes that opens
// a fenced code block on line, or "" when line opens none.
func fenceMarker(line string) string {
	if len(line) < 3 || (line[0] != '`' && line[0] != '~') {
		return ""
	}
	n := 0
	for n < len(line) && line[n] == line[0] {
		n++
	}
	if n < 3 {
		return ""
	}
	return line[:n]
}

func parseDueTimeMatch(match []string) (time.Time, bool) {
	year, _ := strconv.Atoi(match[1])
	month, _ := strconv.Atoi(match[2])
	day, _ := strconv.Atoi(match[3])
	hour, minute, second := 23, 59, 59
	if match[4] != "" && match[5] != "" {
		hour, _ = strconv.Atoi(match[4])
		minute, _ = strconv.Atoi(match[5])
		second = 0
	}
	// Year 0000 is before the earliest time a timestamp can hold.
	if year < 1 {
		return time.Time{}, false
	}
	t := time.Date(year, time.Month(month), day, hour, minute, second, 0, time.UTC)
	// time.Date normalizes out-of-range values, such as February 30, so a
	// round trip that changes them means the token named no real time.
	if t.Year() != year || int(t.Month()) != month || t.Day() != day || t.Hour() != hour || t.Minute() != minute {
		return time.Time{}, false
	}
	return t, true
}
