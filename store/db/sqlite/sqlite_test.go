package sqlite

import (
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/internal/profile"
)

func TestNewDBKeepsQueryParametersOfTheDSN(t *testing.T) {
	tests := []struct {
		name string
		dsn  func(dir string) string
	}{
		{
			name: "path with a pragma",
			dsn: func(dir string) string {
				return filepath.Join(dir, "memos.db") + "?_pragma=synchronous(NORMAL)"
			},
		},
		{
			name: "file URI with a query",
			dsn: func(dir string) string {
				return "file:" + filepath.Join(dir, "memos.db") + "?cache=private&_pragma=synchronous(NORMAL)"
			},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			driver, err := NewDB(&profile.Profile{DSN: test.dsn(t.TempDir())})
			require.NoError(t, err)
			t.Cleanup(func() { require.NoError(t, driver.Close()) })
			db := driver.GetDB()

			// The DSN's own parameter applies.
			var synchronous int
			require.NoError(t, db.QueryRow("PRAGMA synchronous").Scan(&synchronous))
			require.Equal(t, 1, synchronous)

			// So do the connection settings NewDB adds.
			var journalMode string
			require.NoError(t, db.QueryRow("PRAGMA journal_mode").Scan(&journalMode))
			require.Equal(t, "wal", journalMode)
			var busyTimeout int
			require.NoError(t, db.QueryRow("PRAGMA busy_timeout").Scan(&busyTimeout))
			require.Equal(t, 10000, busyTimeout)
		})
	}
}
