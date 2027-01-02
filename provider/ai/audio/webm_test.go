package audio

import (
	"bytes"
	"encoding/binary"
	"testing"

	"github.com/at-wat/ebml-go"
	"github.com/at-wat/ebml-go/webm"
	"github.com/stretchr/testify/require"
)

func TestIsWebMContentType(t *testing.T) {
	cases := []struct {
		in   string
		want bool
	}{
		{"audio/webm", true},
		{"audio/webm;codecs=opus", true},
		{"audio/webm; codecs=opus", true},
		{"AUDIO/WEBM", true},
		{"  audio/webm  ", true},
		{"audio/wav", false},
		{"audio/mp4", false},
		{"video/webm", false},
		{"", false},
		{"webm", false},
	}
	for _, tc := range cases {
		t.Run(tc.in, func(t *testing.T) {
			require.Equal(t, tc.want, IsWebMContentType(tc.in))
		})
	}
}

func TestWebMOpusToWAV_RejectsInvalidInput(t *testing.T) {
	t.Run("empty", func(t *testing.T) {
		_, err := WebMOpusToWAV(nil)
		require.Error(t, err)
	})

	t.Run("not webm", func(t *testing.T) {
		_, err := WebMOpusToWAV([]byte("hello world this is not webm"))
		require.Error(t, err)
	})

	t.Run("truncated webm header bytes", func(t *testing.T) {
		// Valid EBML magic but no Segment.
		_, err := WebMOpusToWAV([]byte{0x1A, 0x45, 0xDF, 0xA3})
		require.Error(t, err)
	})

	t.Run("leaf larger than the input", func(t *testing.T) {
		// A Void element declaring 32 bytes, with its payload missing.
		_, err := WebMOpusToWAV([]byte{0xEC, 0xA0})
		require.ErrorIs(t, err, ebml.ErrTooLargeElement)
	})
}

func TestParseWebMInterleavedBlocks(t *testing.T) {
	type cluster struct {
		First      ebml.Block `ebml:"SimpleBlock"`
		BlockGroup webmBlock
		Last       ebml.Block `ebml:"SimpleBlock"`
	}
	var doc struct{ Segment struct{ Cluster []cluster } }
	block := func(ms int16) ebml.Block {
		return ebml.Block{TrackNumber: 1, Timecode: ms, Data: [][]byte{{0xf8, 0xff, 0xfe}}}
	}
	doc.Segment.Cluster = []cluster{
		{First: block(0), BlockGroup: webmBlock{Block: block(20)}, Last: block(40)},
		{First: block(60), BlockGroup: webmBlock{Block: block(80)}, Last: block(100)},
	}
	var input bytes.Buffer
	require.NoError(t, ebml.Marshal(&doc, &input))
	_, blocks, err := parseWebM(input.Bytes())
	require.NoError(t, err)
	require.Len(t, blocks, 6)
	for i, b := range blocks {
		require.Equal(t, int16(i*20), b.Block.Timecode)
	}
}

func TestWebMOpusToSpeechWAV(t *testing.T) {
	// Each Opus silence packet produces 960 samples per channel at 48 kHz.
	head := make([]byte, 19)
	copy(head, "OpusHead")
	head[8], head[9] = 1, 2
	binary.LittleEndian.PutUint16(head[10:], 1000) // pre-skip spans two packets
	doc := struct{ Segment webm.Segment }{}
	doc.Segment.Tracks.TrackEntry = []webm.TrackEntry{{
		TrackNumber: 1, TrackType: 2, CodecID: "A_OPUS", CodecPrivate: head, Audio: &webm.Audio{Channels: 2, SamplingFrequency: 48000},
	}}
	silence := ebml.Block{TrackNumber: 1, Data: [][]byte{{0xf8, 0xff, 0xfe}}}
	doc.Segment.Cluster = []webm.Cluster{{SimpleBlock: []ebml.Block{silence, silence}}}
	var input bytes.Buffer
	require.NoError(t, ebml.Marshal(&doc, &input))
	const size = 44 + (2*960-1000)*2*2
	wav, err := WebMOpusToSpeechWAV(input.Bytes(), 1)
	require.NoError(t, err)
	require.Len(t, wav, 44+(2*320-333)*2)
	require.Equal(t, uint16(1), binary.LittleEndian.Uint16(wav[22:]))
	require.Equal(t, uint32(16000), binary.LittleEndian.Uint32(wav[24:]))
	original, err := WebMOpusToWAV(input.Bytes())
	require.NoError(t, err)
	require.Len(t, original, size)

	// An invalid trailing packet must never be decoded after the limit trips.
	doc.Segment.Cluster[0].SimpleBlock = append(doc.Segment.Cluster[0].SimpleBlock, ebml.Block{TrackNumber: 1, Data: [][]byte{{0xff}}})
	input.Reset()
	require.NoError(t, ebml.Marshal(&doc, &input))
	_, err = WebMOpusToWAV(input.Bytes())
	require.ErrorContains(t, err, "decode opus packet")
	wav, err = decodeWebM(input.Bytes(), 16000, 306)
	require.ErrorIs(t, err, ErrWAVTooLarge)
	require.Nil(t, wav)
}

func TestSpeechWAVEndPadding(t *testing.T) {
	type group struct {
		Block          ebml.Block
		DiscardPadding int64
	}
	var doc struct {
		Segment struct {
			Tracks  webm.Tracks
			Cluster struct{ BlockGroup []group }
		}
	}
	doc.Segment.Tracks.TrackEntry = []webm.TrackEntry{{
		TrackNumber: 1, TrackType: 2, CodecID: "A_OPUS",
		CodecPrivate: []byte("OpusHead\x01\x01\x00\x00\x80\xbb\x00\x00\x00\x00\x00"),
		Audio:        &webm.Audio{Channels: 1, SamplingFrequency: 48000},
	}}
	// Only the first 15 ms of the 20 ms packet belong to the recording.
	last := group{Block: ebml.Block{TrackNumber: 1, Data: [][]byte{{0xf8, 0xff, 0xfe}}}, DiscardPadding: 5_000_000}
	doc.Segment.Cluster.BlockGroup = []group{last}
	var input bytes.Buffer
	require.NoError(t, ebml.Marshal(&doc, &input))
	wav, err := decodeWebM(input.Bytes(), 16000, 240)
	require.NoError(t, err)
	require.Len(t, wav, 44+240*2)
	doc.Segment.Cluster.BlockGroup = []group{last, last}
	input.Reset()
	require.NoError(t, ebml.Marshal(&doc, &input))
	_, err = WebMOpusToSpeechWAV(input.Bytes(), 120)
	require.ErrorContains(t, err, "after Opus end padding")
}

func TestWriteWAV(t *testing.T) {
	wav := bytes.NewBuffer(make([]byte, wavHeaderSize))
	frame := []int16{-32768, 32767}
	appendPCM(wav, frame)
	frame[0], frame[1] = -1, 0x1234
	appendPCM(wav, frame)
	writeWAVHeader(wav.Bytes(), 48000, 2)

	data := wav.Bytes()
	require.Equal(t, uint32(len(data)-8), binary.LittleEndian.Uint32(data[4:]))
	require.Equal(t, uint16(2), binary.LittleEndian.Uint16(data[22:]))
	require.Equal(t, uint32(48000), binary.LittleEndian.Uint32(data[24:]))
	require.Equal(t, uint32(8), binary.LittleEndian.Uint32(data[40:]))
	require.Equal(t, []byte{0x00, 0x80, 0xff, 0x7f, 0xff, 0xff, 0x34, 0x12}, data[wavHeaderSize:])
}

func monoWebM(t testing.TB, blocks []ebml.Block) []byte {
	t.Helper()
	head := make([]byte, 19)
	copy(head, "OpusHead")
	head[8], head[9] = 1, 1
	doc := struct{ Segment webm.Segment }{}
	doc.Segment.Tracks.TrackEntry = []webm.TrackEntry{{
		TrackNumber:  1,
		TrackType:    2,
		CodecID:      "A_OPUS",
		CodecPrivate: head,
		Audio:        &webm.Audio{Channels: 1, SamplingFrequency: 48000},
	}}
	doc.Segment.Cluster = []webm.Cluster{{SimpleBlock: blocks}}
	var input bytes.Buffer
	require.NoError(t, ebml.Marshal(&doc, &input))
	return input.Bytes()
}

func TestWebMOpusToWAVWithMaxBytes(t *testing.T) {
	silence := ebml.Block{TrackNumber: 1, Data: [][]byte{{0xf8, 0xff, 0xfe}}}
	input := monoWebM(t, []ebml.Block{silence})

	const exactSize = wavHeaderSize + 960*wavBytesPerSample

	_, err := WebMOpusToWAVWithMaxBytes(input, wavHeaderSize-1)
	require.ErrorIs(t, err, ErrWAVTooLarge)

	_, err = WebMOpusToWAVWithMaxBytes(input, wavHeaderSize)
	require.ErrorIs(t, err, ErrWAVTooLarge)

	_, err = WebMOpusToWAVWithMaxBytes(input, exactSize-1)
	require.ErrorIs(t, err, ErrWAVTooLarge)

	wav, err := WebMOpusToWAVWithMaxBytes(input, exactSize)
	require.NoError(t, err)
	require.Len(t, wav, exactSize)

	// Abort before reaching an invalid trailing packet once maxBytes is exceeded.
	input = monoWebM(t, []ebml.Block{silence, silence, {TrackNumber: 1, Data: [][]byte{{0xff}}}})
	_, err = WebMOpusToWAVWithMaxBytes(input, exactSize)
	require.ErrorIs(t, err, ErrWAVTooLarge)
}

func BenchmarkWebMOpusToWAVWithMaxBytes(b *testing.B) {
	// At 48 kHz, 150 seconds of mono audio fits just under Gemini's 14 MiB limit.
	blocks := make([]ebml.Block, 150*50)
	for i := range blocks {
		blocks[i] = ebml.Block{TrackNumber: 1, Data: [][]byte{{0xf8, 0xff, 0xfe}}}
	}
	input := monoWebM(b, blocks)
	b.ReportAllocs()
	for b.Loop() {
		if _, err := WebMOpusToWAVWithMaxBytes(input, 14<<20); err != nil {
			b.Fatal(err)
		}
	}
}
