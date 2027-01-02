package motionphoto

import (
	"bytes"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/usememos/memos/internal/testutil"
)

func TestDetectJPEGReader(t *testing.T) {
	for _, blob := range [][]byte{nil, []byte("not a JPEG"), []byte("\xff\xd8 no motion marker here at all")} {
		detected, err := DetectJPEGReader(bytes.NewReader(blob), int64(len(blob)))
		require.NoError(t, err)
		require.Nil(t, detected)
	}
	fixture := testutil.BuildMotionPhotoJPEG()
	detected, err := DetectJPEGReader(bytes.NewReader(fixture), int64(len(fixture)))
	require.NoError(t, err)
	require.NotNil(t, detected)
	require.True(t, looksLikeMP4(fixture[detected.VideoStart:]))
	require.EqualValues(t, 123456, detected.PresentationTimestampUs)

	// Exercise MP4 headers straddling both sides of the backwards scan boundary.
	for offset := -12; offset <= 12; offset++ {
		blob := make([]byte, 200_000)
		copy(blob, []byte("\xff\xd8 Camera:MotionPhoto=\"1\""))
		start := len(blob) - 64*1024 + offset
		copy(blob[start:], []byte{0, 0, 0, 16, 'f', 't', 'y', 'p', 'm', 'p', '4', '2'})
		detected, err := DetectJPEGReader(bytes.NewReader(blob), int64(len(blob)))
		require.NoError(t, err)
		require.NotNil(t, detected, "offset %d", offset)
		require.Equal(t, start, detected.VideoStart, "offset %d", offset)
	}

	// Prefer the explicit MicroVideoOffset even when a later ftyp box exists.
	blob := make([]byte, 1024)
	copy(blob, []byte("\xff\xd8 Camera:MotionPhoto=\"1\" Camera:MicroVideoOffset=\"128\""))
	copy(blob[896:], []byte{0, 0, 0, 16, 'f', 't', 'y', 'p', 'm', 'p', '4', '2'})
	copy(blob[1000:], []byte{0, 0, 0, 16, 'f', 't', 'y', 'p', 'm', 'p', '4', '2'})
	detected, err = DetectJPEGReader(bytes.NewReader(blob), int64(len(blob)))
	require.NoError(t, err)
	require.Equal(t, 896, detected.VideoStart)
}

func TestDetectJPEGReaderMicroVideoTimestamp(t *testing.T) {
	const microVideo = `GCamera:MicroVideo="1" GCamera:MicroVideoOffset="128" GCamera:MicroVideoPresentationTimestampUs="980000"`
	for metadata, want := range map[string]int64{
		microVideo: 980000,
		// Other namespaces can use the same local names.
		microVideo + ` OtherCamera:MotionPhoto="1"`:                                 980000,
		microVideo + ` OtherCamera:MotionPhotoPresentationTimestampUs="123456"`:     980000,
		microVideo + ` <Camera:MotionPhoto>1</Camera:MotionPhoto>`:                  0,
		`Camera:MicroVideo="1" OtherCamera:MicroVideoPresentationTimestampUs="900"`: 0,
		// Motion Photo readers must ignore the MicroVideo properties.
		microVideo + ` GCamera:MotionPhoto="1" GCamera:MotionPhotoPresentationTimestampUs="123456"`: 123456,
		microVideo + ` GCamera:MotionPhoto="1"`:                                                     0,
	} {
		blob := make([]byte, 1024)
		copy(blob, "\xff\xd8 "+metadata)
		copy(blob[896:], []byte{0, 0, 0, 16, 'f', 't', 'y', 'p', 'm', 'p', '4', '2'})
		detected, err := DetectJPEGReader(bytes.NewReader(blob), int64(len(blob)))
		require.NoError(t, err)
		require.Equal(t, 896, detected.VideoStart)
		require.Equal(t, want, detected.PresentationTimestampUs)
	}
}

func TestDetectJPEGReaderCameraNamespace(t *testing.T) {
	const camera = "http://ns.google.com/photos/1.0/camera/"
	for _, tc := range []struct {
		name, props string
		want        int64
	}{
		{"alternate prefix", `xmlns:OtherCamera="` + camera + `" OtherCamera:MotionPhoto="1" OtherCamera:MotionPhotoPresentationTimestampUs="123456"`, 123456},
		{"short prefix", `xmlns:c="` + camera + `" c:MotionPhoto="1" c:MotionPhotoPresentationTimestampUs="345"`, 345},
		{"wrong namespace", `xmlns:Camera="urn:other" Camera:MotionPhoto="1" Camera:MotionPhotoPresentationTimestampUs="456"`, -1},
		{"unrelated timestamp", `xmlns:c="` + camera + `" xmlns:GCamera="urn:other" c:MicroVideo="1" c:MicroVideoPresentationTimestampUs="789" GCamera:MotionPhotoPresentationTimestampUs="123"`, 789},
		{"modern ignores legacy", `xmlns:c="` + camera + `" c:MotionPhoto="1" c:MicroVideoPresentationTimestampUs="789"`, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			blob := make([]byte, 1024)
			copy(blob, "\xff\xd8 "+`<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description `+tc.props+`/></rdf:RDF>`)
			copy(blob[896:], []byte{0, 0, 0, 16, 'f', 't', 'y', 'p', 'm', 'p', '4', '2'})
			got := DetectJPEG(blob)
			if tc.want < 0 {
				require.Nil(t, got)
				return
			}
			require.NotNil(t, got)
			require.Equal(t, tc.want, got.PresentationTimestampUs)
		})
	}
}

func TestCameraNamespaceScope(t *testing.T) {
	const packet = `<x:xmpmeta xmlns:x="adobe:ns:meta/" xmlns:c="http://ns.google.com/photos/1.0/camera/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
 <rdf:Description c:MotionPhoto="1">
 <c:MotionPhotoPresentationTimestampUs> 123456 </c:MotionPhotoPresentationTimestampUs>
 </rdf:Description>
 <rdf:Description xmlns:c="urn:other" c:MotionPhotoPresentationTimestampUs="900"/>
 </rdf:RDF></x:xmpmeta>`
	props, ok := cameraProperties([]byte(packet))
	require.True(t, ok)
	require.Equal(t, "123456", props["MotionPhotoPresentationTimestampUs"])
}

func TestDetectJPEGReaderMultiplePackets(t *testing.T) {
	const unrelated = `<rdf:Description xmlns:Camera="urn:other" Camera:MotionPhoto="1" Camera:MotionPhotoPresentationTimestampUs="456"/>`
	const modern = `<rdf:Description xmlns:c="http://ns.google.com/photos/1.0/camera/" c:MotionPhoto="1" c:MotionPhotoPresentationTimestampUs="123456"/>`
	const mixed = `<rdf:Description xmlns:c="http://ns.google.com/photos/1.0/camera/" c:MicroVideo="1" c:MicroVideoPresentationTimestampUs="980000" c:MotionPhotoPresentationTimestampUs="123456"/>`
	const legacy = `<rdf:Description xmlns:c="http://ns.google.com/photos/1.0/camera/" c:MicroVideo="1" c:MicroVideoPresentationTimestampUs="980000"/>`
	const damaged = `<rdf:Description xmlns:GCamera="http://ns.google.com/photos/1.0/camera/" label="` + "\xff" + `" GCamera:MotionPhoto="1" GCamera:MotionPhotoPresentationTimestampUs="123456"/>`
	for name, packets := range map[string][]string{
		"legacy before modern":     {legacy, modern},
		"modern before legacy":     {modern, legacy},
		"damaged before unrelated": {damaged, unrelated},
		"unrelated before damaged": {unrelated, damaged},
		"camera in second packet":  {unrelated, modern},
		"camera in first packet":   {modern, unrelated},
		"mixed timestamps":         {mixed},
		"only unrelated packets":   {unrelated, unrelated},
	} {
		t.Run(name, func(t *testing.T) {
			blob := []byte{0xff, 0xd8}
			for _, packet := range packets {
				data := "http://ns.adobe.com/xap/1.0/\x00" + `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` + packet + `</rdf:RDF>`
				size := len(data) + 2
				blob = append(blob, 0xff, 0xe1, byte(size>>8), byte(size))
				blob = append(blob, data...)
			}
			blob = append(blob, 0xff, 0xd9)
			blob = append(blob, 0, 0, 0, 12, 'f', 't', 'y', 'p', 'm', 'p', '4', '2')
			got := DetectJPEG(blob)
			if name == "only unrelated packets" {
				require.Nil(t, got)
				return
			}
			require.NotNil(t, got)
			require.EqualValues(t, 123456, got.PresentationTimestampUs)
		})
	}
}

func TestTruncatedCameraPacketAfterUnrelatedPacket(t *testing.T) {
	const unrelated = `<rdf:Description xmlns:Camera="urn:other" Camera:MotionPhoto="1" Camera:MotionPhotoPresentationTimestampUs="456"/>`
	const start = `<rdf:Description xmlns:GCamera="http://ns.google.com/photos/1.0/camera/" GCamera:MotionPhoto="1" GCamera:MotionPhotoPresentationTimestampUs="123456"`
	for _, suffix := range []string{">", " label=\""} {
		blob := make([]byte, maxMetadataScanBytes)
		copy(blob, "\xff\xd8"+unrelated)
		copy(blob[len(blob)-len(start)-len(suffix):], start+suffix)
		blob = append(blob, 0, 0, 0, 12, 'f', 't', 'y', 'p', 'm', 'p', '4', '2')
		got := DetectJPEG(blob)
		require.NotNil(t, got)
		require.EqualValues(t, 123456, got.PresentationTimestampUs)
	}
}
