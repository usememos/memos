// Package audio provides audio container/codec helpers for AI providers.
//
// The motivating use case is Gemini transcription: Gemini's audio inputs
// require WAV/MP3/AIFF/AAC/OGG/FLAC, but browser MediaRecorder defaults to
// WebM/Opus. This package converts WebM/Opus into 16-bit PCM WAV using
// pure-Go decoders — no ffmpeg or other system dependency.
package audio

import (
	"bytes"
	"encoding/binary"
	"io"
	"strings"

	"github.com/at-wat/ebml-go"
	"github.com/at-wat/ebml-go/webm"
	"github.com/pion/opus"
	"github.com/pkg/errors"
)

const (
	wavHeaderSize        = 44
	wavBytesPerSample    = 2
	opusOutputSampleRate = 48000
	// maxOpusPacketSamples is Opus's spec maximum: 120 ms at 48 kHz.
	maxOpusPacketSamples = 5760
	// opusCodecID is the WebM TrackEntry CodecID for an Opus audio track.
	opusCodecID = "A_OPUS"
	// opusHeadMinLength is the minimum size of the OpusHead identification
	// header stored in TrackEntry.CodecPrivate.
	opusHeadMinLength = 19
)

// ErrWAVTooLarge indicates the decoded recording would exceed the output limit.
var ErrWAVTooLarge = errors.New("decoded WAV exceeds size limit")

// WebMOpusToWAV decodes a WebM/Opus file into 16-bit PCM WAV bytes.
//
// The output is mono or stereo at 48 kHz (Opus's native decode rate),
// regardless of the original encoder's hint. Pre-skip samples declared in
// the OpusHead are discarded to avoid the encoder's startup padding.
//
// The function reads the entire WebM document into memory; callers should
// enforce their own size limits before invoking it.
func WebMOpusToWAV(input []byte) ([]byte, error) {
	return decodeWebM(input, opusOutputSampleRate, -1)
}

// WebMOpusToWAVWithMaxBytes decodes a WebM/Opus file into 16-bit PCM WAV bytes,
// aborting with ErrWAVTooLarge as soon as the output would exceed maxBytes.
func WebMOpusToWAVWithMaxBytes(input []byte, maxBytes int) ([]byte, error) {
	if maxBytes < wavHeaderSize {
		return nil, ErrWAVTooLarge
	}
	return decodeWebM(input, opusOutputSampleRate, (maxBytes-wavHeaderSize)/wavBytesPerSample)
}

// WebMOpusToSpeechWAV decodes directly to 16 kHz mono PCM. The Opus
// decoder handles resampling and stereo downmixing. Cap output during
// decoding, before growing the PCM buffer or constructing the WAV.
func WebMOpusToSpeechWAV(input []byte, maxSeconds int) ([]byte, error) {
	const speechRate = 16000
	if maxSeconds <= 0 {
		return nil, ErrWAVTooLarge
	}
	return decodeWebM(input, speechRate, maxSeconds*speechRate)
}

// webm.BlockGroup omits DiscardPadding, which can put an exact-length
// recording over the duration limit if the encoder padded its last packet.
type webmBlock struct {
	Block          ebml.Block
	DiscardPadding int64
}

func parseWebM(input []byte) ([]webm.TrackEntry, []webmBlock, error) {
	var doc struct {
		Segment struct {
			Tracks  webm.Tracks
			Cluster struct {
				SimpleBlock ebml.Block
				BlockGroup  *webmBlock
			}
		}
	}
	// SimpleBlock and BlockGroup can alternate. Collect each as it finishes
	// so the Opus decoder receives packets in file order, including padding.
	var blocks []webmBlock
	cluster := &doc.Segment.Cluster
	collect := func(elem *ebml.Element) {
		switch elem.Type {
		case ebml.ElementSimpleBlock:
			blocks = append(blocks, webmBlock{Block: cluster.SimpleBlock})
		case ebml.ElementBlockGroup:
			blocks = append(blocks, *cluster.BlockGroup)
		default:
			return
		}
	}
	// Bound allocations from declared element sizes before reading their data.
	err := ebml.Unmarshal(bytes.NewReader(input), &doc,
		ebml.WithMaxLeafElementSize(uint64(max(1, len(input)))),
		ebml.WithElementReadHooks(collect),
	)
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, nil, errors.Wrap(err, "parse webm")
	}
	return doc.Segment.Tracks.TrackEntry, blocks, nil
}

func decodeWebM(input []byte, rate, remainingSamples int) ([]byte, error) {
	tracks, blocks, err := parseWebM(input)
	if err != nil {
		return nil, err
	}
	track := findOpusTrack(tracks)
	if track == nil {
		return nil, errors.New("webm has no Opus audio track")
	}
	if len(track.CodecPrivate) < opusHeadMinLength {
		return nil, errors.Errorf("invalid OpusHead: expected at least %d bytes, got %d", opusHeadMinLength, len(track.CodecPrivate))
	}

	channels := int(track.Audio.Channels)
	if channels < 1 || channels > 2 {
		return nil, errors.Errorf("unsupported Opus channel count: %d", channels)
	}
	preSkip := int(binary.LittleEndian.Uint16(track.CodecPrivate[10:12]))

	speech := rate != opusOutputSampleRate
	if speech {
		channels = 1
		// OpusHead expresses pre-skip in 48 kHz samples at every output rate.
		preSkip = (preSkip*rate + opusOutputSampleRate/2) / opusOutputSampleRate
	}
	decoder := opus.NewDecoder()
	if err := decoder.Init(rate, channels); err != nil {
		return nil, errors.Wrap(err, "init opus decoder")
	}

	skip := preSkip * channels
	wav := bytes.NewBuffer(make([]byte, wavHeaderSize))
	frame := make([]int16, maxOpusPacketSamples*channels)

	var trimmedEnd bool
	for _, group := range blocks {
		block := group.Block
		if block.TrackNumber != track.TrackNumber {
			continue
		}
		for i, packet := range block.Data {
			if len(packet) == 0 {
				continue
			}
			// Honor end padding only once, so repeated padding cannot bypass the decode limit.
			if trimmedEnd {
				return nil, errors.New("unexpected audio after Opus end padding")
			}
			n, err := decoder.DecodeToInt16(packet, frame)
			if err != nil {
				return nil, errors.Wrap(err, "decode opus packet")
			}
			samples := frame[:n*channels]
			discarded := min(skip, len(samples))
			skip -= discarded
			samples = samples[discarded:]
			if paddingNS := group.DiscardPadding; speech && paddingNS > 0 && i == len(block.Data)-1 {
				if paddingNS > 120_000_000 {
					return nil, errors.New("invalid Opus discard padding")
				}
				trim := int((paddingNS*int64(rate) + 500_000_000) / 1_000_000_000)
				if trim > len(samples) {
					return nil, errors.New("invalid Opus discard padding")
				}
				samples = samples[:len(samples)-trim]
				trimmedEnd = true
			}
			if remainingSamples >= 0 {
				if len(samples) > remainingSamples {
					return nil, ErrWAVTooLarge
				}
				remainingSamples -= len(samples)
			}
			appendPCM(wav, samples)
		}
	}

	writeWAVHeader(wav.Bytes(), rate, channels)
	return wav.Bytes(), nil
}

// IsWebMContentType reports whether the MIME type is WebM audio.
// Both "audio/webm" and "audio/webm; codecs=opus" return true.
func IsWebMContentType(contentType string) bool {
	contentType = strings.TrimSpace(contentType)
	if contentType == "" {
		return false
	}
	if i := strings.IndexByte(contentType, ';'); i >= 0 {
		contentType = contentType[:i]
	}
	return strings.EqualFold(strings.TrimSpace(contentType), "audio/webm")
}

func findOpusTrack(entries []webm.TrackEntry) *webm.TrackEntry {
	for i := range entries {
		entry := &entries[i]
		if entry.CodecID == opusCodecID && entry.Audio != nil {
			return entry
		}
	}
	return nil
}

// Encode into the final WAV as the decoder reuses its frame buffer.
func appendPCM(wav *bytes.Buffer, samples []int16) {
	wav.Grow(len(samples) * wavBytesPerSample)
	dst := wav.AvailableBuffer()
	for _, sample := range samples {
		dst = binary.LittleEndian.AppendUint16(dst, uint16(sample))
	}
	wav.Write(dst)
}

// Backfill the header once the final PCM length is known.
// Reference layout: http://soundfile.sapp.org/doc/WaveFormat/
func writeWAVHeader(wav []byte, sampleRate, channels int) {
	const bitsPerSample = wavBytesPerSample * 8
	blockAlign := channels * wavBytesPerSample
	byteRate := sampleRate * blockAlign
	dataSize := len(wav) - wavHeaderSize

	buf := bytes.NewBuffer(wav[:0:wavHeaderSize])
	buf.WriteString("RIFF")
	_ = binary.Write(buf, binary.LittleEndian, uint32(36+dataSize))
	buf.WriteString("WAVE")

	buf.WriteString("fmt ")
	_ = binary.Write(buf, binary.LittleEndian, uint32(16))
	_ = binary.Write(buf, binary.LittleEndian, uint16(1)) // PCM
	_ = binary.Write(buf, binary.LittleEndian, uint16(channels))
	_ = binary.Write(buf, binary.LittleEndian, uint32(sampleRate))
	_ = binary.Write(buf, binary.LittleEndian, uint32(byteRate))
	_ = binary.Write(buf, binary.LittleEndian, uint16(blockAlign))
	_ = binary.Write(buf, binary.LittleEndian, uint16(bitsPerSample))

	buf.WriteString("data")
	_ = binary.Write(buf, binary.LittleEndian, uint32(dataSize))
}
