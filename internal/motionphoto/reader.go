package motionphoto

import (
	"bytes"
	"errors"
	"io"
	"math"
	"strconv"
)

// DetectJPEGReader detects embedded video without loading the JPEG into memory.
// It reads at most the metadata header plus the blocks needed to locate the video.
func DetectJPEGReader(reader io.ReaderAt, size int64) (*Detection, error) {
	if size < 16 {
		return nil, nil
	}
	header := make([]byte, min(size, maxMetadataScanBytes))
	if err := readAtFull(reader, header, 0); err != nil {
		return nil, err
	}
	if !bytes.HasPrefix(header, []byte{0xFF, 0xD8}) || !motionPhotoMarkerRegex.Match(header) {
		return nil, nil
	}
	text := string(header)
	makeDetection := func(start int64) (*Detection, error) {
		if start < 0 || start > int64(math.MaxInt) {
			return nil, errors.New("embedded video offset overflows int")
		}
		return &Detection{VideoStart: int(start), PresentationTimestampUs: parsePresentationTimestampUs(text)}, nil
	}
	if matches := microVideoOffsetRegex.FindStringSubmatch(text); len(matches) == 2 {
		if offset, err := strconv.ParseInt(matches[1], 10, 64); err == nil && offset >= 12 && offset < size {
			var probe [12]byte
			if err := readAtFull(reader, probe[:], size-offset); err != nil {
				return nil, err
			}
			if looksLikeMP4(probe[:]) {
				return makeDetection(size - offset)
			}
		}
	}

	// Fall back to the last valid ftyp box, scanning backwards with overlap so
	// a box header crossing a block boundary is still found.
	buffer := make([]byte, 64*1024)
	for end := size; end >= 12; {
		start := max(int64(0), end-int64(len(buffer)))
		block := buffer[:end-start]
		if err := readAtFull(reader, block, start); err != nil {
			return nil, err
		}
		if index := findEmbeddedMP4Start(block); index >= 0 {
			return makeDetection(start + int64(index))
		}
		if start == 0 {
			break
		}
		end = start + 11
	}
	return nil, nil
}

// readAtFull honors the io.ReaderAt contract: a read that fills buf at the
// exact end of the source may return (len(buf), io.EOF).
func readAtFull(reader io.ReaderAt, buf []byte, offset int64) error {
	n, err := reader.ReadAt(buf, offset)
	if err == nil || (errors.Is(err, io.EOF) && n == len(buf)) {
		return nil
	}
	return err
}
