package memoexport

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"io"
	"math"
	"runtime"
	"testing"

	"github.com/stretchr/testify/require"
)

// A container whose entries declare far more bytes than it holds is refused
// before any entry is read.
func TestReadRejectsDecompressionBomb(t *testing.T) {
	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)
	entry, err := writer.Create(AttachmentsDir + "bomb/zeros.bin")
	require.NoError(t, err)
	zeros := make([]byte, 1<<20)
	for range 80 {
		_, err = entry.Write(zeros)
		require.NoError(t, err)
	}
	require.NoError(t, writer.Close())
	require.Less(t, buf.Len(), 1<<20, "80 MiB of zeros deflates to well under a mebibyte")

	_, err = Read(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	require.Error(t, err)
	require.Contains(t, err.Error(), "uncompressed bytes")
	_ = io.EOF
}

// Inflating CompressedSize in a central directory header must not raise the
// decompression budget above the actual archive size.
func TestReadRejectsDecompressionBombWithForgedCompressedSize(t *testing.T) {
	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)

	padName := AttachmentsDir + "pad/pad.bin"
	padEntry, err := writer.Create(padName)
	require.NoError(t, err)
	_, err = padEntry.Write([]byte("x"))
	require.NoError(t, err)

	bombEntry, err := writer.Create(AttachmentsDir + "bomb/zeros.bin")
	require.NoError(t, err)
	zeros := make([]byte, 1<<20)
	for range 80 {
		_, err = bombEntry.Write(zeros)
		require.NoError(t, err)
	}
	require.NoError(t, writer.Close())

	raw := append([]byte(nil), buf.Bytes()...)
	require.Less(t, len(raw), 1<<20)

	nameIdx := bytes.LastIndex(raw, []byte(padName))
	require.GreaterOrEqual(t, nameIdx, 46)
	cdStart := nameIdx - 46
	require.Equal(t, []byte("PK\x01\x02"), raw[cdStart:cdStart+4])
	binary.LittleEndian.PutUint32(raw[cdStart+20:cdStart+24], 2<<20)

	_, err = Read(bytes.NewReader(raw), int64(len(raw)))
	require.Error(t, err)
	require.Contains(t, err.Error(), "uncompressed bytes")
}

func TestAddDeclaredUncompressedRejectsOverflow(t *testing.T) {
	limit, capped := expansionLimit(1024)
	require.True(t, capped)

	total, exceeded := addDeclaredUncompressed(1<<63, 1<<63, limit, capped)
	require.True(t, exceeded)
	require.Equal(t, uint64(0), total)

	_, exceeded = addDeclaredUncompressed(0, math.MaxUint64, limit, capped)
	require.True(t, exceeded)

	total, exceeded = addDeclaredUncompressed(1024, 2048, limit, capped)
	require.False(t, exceeded)
	require.Equal(t, uint64(3072), total)
}

func TestEntryPreallocCapAndForgedUncompressedSize(t *testing.T) {
	require.Equal(t, maxEntryPreallocBytes, entryPreallocCap(64<<20, maxContentBytes))
	require.Equal(t, maxEntryPreallocBytes, entryPreallocCap(math.MaxUint64, math.MaxInt64))
	require.Equal(t, 128, entryPreallocCap(128, maxContentBytes))
	require.Equal(t, 0, entryPreallocCap(128, 0))
	require.Equal(t, 0, entryPreallocCap(0, maxContentBytes))

	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)
	const entryName = "memos/m1.md"
	entry, err := writer.Create(entryName)
	require.NoError(t, err)
	_, err = entry.Write([]byte("x"))
	require.NoError(t, err)
	require.NoError(t, writer.Close())

	raw := append([]byte(nil), buf.Bytes()...)
	nameIdx := bytes.LastIndex(raw, []byte(entryName))
	require.GreaterOrEqual(t, nameIdx, 46)
	cdStart := nameIdx - 46
	require.Equal(t, []byte("PK\x01\x02"), raw[cdStart:cdStart+4])
	// Patch central-directory UncompressedSize to 64 MiB while the entry holds 1 byte.
	binary.LittleEndian.PutUint32(raw[cdStart+24:cdStart+28], 64<<20)

	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	require.NoError(t, err)
	require.Len(t, zr.File, 1)
	require.Equal(t, uint64(64<<20), zr.File[0].UncompressedSize64)

	archive := &File{entries: map[string]*zip.File{entryName: zr.File[0]}}
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	_, _ = archive.readEntry(entryName, maxContentBytes)
	runtime.ReadMemStats(&after)

	require.Less(t, after.TotalAlloc-before.TotalAlloc, uint64(4<<20), "forged central-directory size must not preallocate 64 MiB")
}
