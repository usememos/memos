package profile

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestValidateInstanceURL(t *testing.T) {
	cases := []struct {
		name    string
		url     string
		want    string
		wantErr bool
	}{
		{name: "empty", url: ""},
		{name: "canonical https", url: "https://memos.example.com", want: "https://memos.example.com"},
		{name: "trim spaces and trailing slash", url: "  https://memos.example.com/app/  ", want: "https://memos.example.com/app"},
		{name: "http with port", url: "http://localhost:8080/", want: "http://localhost:8080"},
		{name: "missing scheme", url: "memos.example.com", wantErr: true},
		{name: "unsupported scheme", url: "ftp://memos.example.com", wantErr: true},
		{name: "missing host", url: "https:///memos", wantErr: true},
		{name: "credentials", url: "https://user:pass@memos.example.com", wantErr: true},
		{name: "query", url: "https://memos.example.com?tenant=one", wantErr: true},
		{name: "fragment", url: "https://memos.example.com/#top", wantErr: true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			p := &Profile{Data: t.TempDir(), Driver: "sqlite", InstanceURL: c.url}
			err := p.Validate()
			if c.wantErr {
				require.Error(t, err)
				return
			}
			require.NoError(t, err)
			require.Equal(t, c.want, p.InstanceURL)
		})
	}
}

func TestValidateRejectsDemoWithNonSQLiteDriver(t *testing.T) {
	p := &Profile{Demo: true, Driver: "postgres", Data: t.TempDir()}
	require.ErrorContains(t, p.Validate(), "demo mode requires the sqlite database driver")
}

func TestCheckDataDirPreservesRootAndTrimsTrailingSlash(t *testing.T) {
	if runtime.GOOS != "windows" {
		root, err := checkDataDir("/")
		require.NoError(t, err)
		require.Equal(t, "/", root)

		multiRoot, err := checkDataDir("///")
		require.NoError(t, err)
		require.Equal(t, "/", multiRoot)
	}

	dir := t.TempDir()
	got, err := checkDataDir(dir + string(filepath.Separator))
	require.NoError(t, err)
	require.Equal(t, dir, got)

	if runtime.GOOS != "windows" {
		base := t.TempDir()
		realParent := filepath.Join(base, "real")
		linkTarget := filepath.Join(realParent, "current")
		realData := filepath.Join(realParent, "data")
		require.NoError(t, os.MkdirAll(linkTarget, 0o750))
		require.NoError(t, os.MkdirAll(realData, 0o750))
		link := filepath.Join(base, "link")
		require.NoError(t, os.Symlink(linkTarget, link))

		symlinkPath := link + "/../data"
		got, err := checkDataDir(symlinkPath + "/")
		require.NoError(t, err)
		require.Equal(t, symlinkPath, got)
	}
}

func TestValidateRejectsDataFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "not-a-directory")
	require.NoError(t, os.WriteFile(path, []byte("not data"), 0o600))

	p := &Profile{Data: path, Driver: "sqlite"}
	require.ErrorContains(t, p.Validate(), "not a directory")
	require.Empty(t, p.DSN)
}
