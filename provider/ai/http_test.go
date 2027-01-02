package ai

import (
	"math"
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestRetryAfter(t *testing.T) {
	for _, tc := range []struct {
		name, milliseconds, seconds string
		delay                       time.Duration
		ok                          bool
	}{
		{"prefer milliseconds", "10", "2", 10 * time.Millisecond, true},
		{"fractional seconds", "bad", "0.25", 250 * time.Millisecond, true},
		{"immediate", "0", "5", 0, true},
		{"past date", "", "Mon, 02 Jan 2006 15:04:05 GMT", 0, true},
		{"invalid", "-1", "NaN", 0, false},
		{"overflow", "", "1e500", math.MaxInt64, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			header := http.Header{"Retry-After-Ms": {tc.milliseconds}, "Retry-After": {tc.seconds}}
			delay, ok := retryAfter(header)
			require.Equal(t, tc.ok, ok)
			require.Equal(t, tc.delay, delay)
		})
	}
}
