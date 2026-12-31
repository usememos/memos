package memoexport

import (
	"math"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestValidateMemoRejectsNaNLocation(t *testing.T) {
	base := func(loc *Location) *Memo {
		return &Memo{
			UID:         "memo-1",
			Creator:     "alice",
			CreateTime:  "2026-01-01T00:00:00Z",
			UpdateTime:  "2026-01-01T00:00:00Z",
			State:       "NORMAL",
			Visibility:  "PRIVATE",
			ContentPath: "memos/memo-1.md",
			Location:    loc,
		}
	}

	_, err := validateMemo(base(&Location{Latitude: math.NaN(), Longitude: 0}))
	require.ErrorContains(t, err, "location is out of range")

	_, err = validateMemo(base(&Location{Latitude: 0, Longitude: math.NaN()}))
	require.ErrorContains(t, err, "location is out of range")
}
