package api

import (
	"bytes"
	"cmp"
	"context"
	"encoding/binary"
	"image/color"
	"image/jpeg"
	"strings"
	"testing"

	"github.com/disintegration/imaging"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/usememos/memos/internal/testutil"
	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/store"
)

// A TIFF is re-encoded as JPEG during EXIF stripping, so the stored attachment
// must advertise the type it is actually encoded as, not the original TIFF.
func TestCreateAttachmentStoresReencodedImageType(t *testing.T) {
	svc := newIntegrationService(t)
	ctx := context.Background()
	user := createSpaceTestUser(ctx, t, svc, "exif-tiff", store.RoleUser)

	img := imaging.New(16, 16, color.RGBA{R: 20, G: 120, B: 220, A: 255})
	var encoded bytes.Buffer
	require.NoError(t, imaging.Encode(&encoded, img, imaging.TIFF))

	created, err := svc.CreateAttachment(userCtx(ctx, user.ID), &apipb.CreateAttachmentRequest{Attachment: &apipb.Attachment{
		Filename: "photo.tiff", Type: "image/tiff", Content: encoded.Bytes(),
	}})
	require.NoError(t, err)
	require.Equal(t, "image/jpeg", created.Type)

	uid := created.Name[len(AttachmentNamePrefix):]
	stored, err := svc.Store.GetAttachment(ctx, &store.FindAttachment{UID: &uid})
	require.NoError(t, err)
	blob, err := svc.GetAttachmentBlob(ctx, stored)
	require.NoError(t, err)
	_, err = jpeg.Decode(bytes.NewReader(blob))
	require.NoError(t, err)
}

// A JPEG holds one image, so a TIFF with more pages is stored as uploaded. A
// thumbnail is not a page: that TIFF still has its EXIF metadata stripped.
func TestCreateAttachmentKeepsEveryTIFFPage(t *testing.T) {
	svc := newIntegrationService(t)
	ctx := context.Background()
	user := createSpaceTestUser(ctx, t, svc, "tiff-pages", store.RoleUser)

	for _, tt := range []struct {
		name     string
		content  []byte
		declared string
		wantType string
	}{
		{name: "two pages", content: testutil.BuildTIFF(0, 0), wantType: "image/tiff"},
		{name: "two pages declared as a JPEG", content: testutil.BuildTIFF(0, 0), declared: "image/jpeg", wantType: "image/tiff"},
		{name: "page after a thumbnail", content: testutil.BuildTIFF(0, 1, 0), wantType: "image/tiff"},
		{name: "one page", content: testutil.BuildTIFF(0), wantType: "image/jpeg"},
		{name: "one page and a thumbnail", content: testutil.BuildTIFF(0, 1), wantType: "image/jpeg"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			created, err := svc.CreateAttachment(userCtx(ctx, user.ID), &apipb.CreateAttachmentRequest{Attachment: &apipb.Attachment{
				Filename: "scan.tif", Type: cmp.Or(tt.declared, "image/tiff"), Content: tt.content,
			}})
			require.NoError(t, err)
			require.Equal(t, tt.wantType, created.Type)

			uid := created.Name[len(AttachmentNamePrefix):]
			stored, err := svc.Store.GetAttachment(ctx, &store.FindAttachment{UID: &uid})
			require.NoError(t, err)
			blob, err := svc.GetAttachmentBlob(ctx, stored)
			require.NoError(t, err)
			require.Equal(t, int64(len(blob)), created.Size)
			if tt.wantType == "image/tiff" {
				require.Equal(t, tt.content, blob)
				return
			}
			_, err = jpeg.Decode(bytes.NewReader(blob))
			require.NoError(t, err)
		})
	}
}

func TestHasMoreTIFFPages(t *testing.T) {
	twoPages := testutil.BuildTIFF(0, 0)
	// linkLast makes the last image link to the one at offset, not end the list.
	linkLast := func(content []byte, offset int) string {
		binary.LittleEndian.PutUint32(content[len(content)-4:], uint32(offset))
		return string(content)
	}
	const (
		imageSize = 2 + 9*12 + 4 // Tag count, tags and link of a BuildTIFF image.
		first     = 8 + 8*8      // After the header and the pixels.
		second    = first + imageSize + 8*8
	)

	// bigEndian returns an image without tags, then one with the given tags. Each
	// is a tag number and its value, stored as a SHORT.
	bigEndian := func(tags ...[2]byte) string {
		content := "MM\x00*\x00\x00\x00\x08" + "\x00\x00\x00\x00\x00\x0e" + "\x00" + string(rune(len(tags)))
		for _, tag := range tags {
			content += "\x00" + string(tag[:1]) + "\x00\x03\x00\x00\x00\x01\x00" + string(tag[1:]) + "\x00\x00"
		}
		return content + "\x00\x00\x00\x00"
	}
	const (
		processingSoftware = 11
		newSubfileType     = 254
		subfileType        = 255
	)

	for _, tt := range []struct {
		name    string
		content string
		want    bool
	}{
		{name: "one page", content: string(testutil.BuildTIFF(0))},
		{name: "two pages", content: string(testutil.BuildTIFF(0, 0)), want: true},
		{name: "pages marked as such", content: string(testutil.BuildTIFF(2, 2)), want: true},
		{name: "thumbnail", content: string(testutil.BuildTIFF(0, 1))},
		{name: "transparency mask", content: string(testutil.BuildTIFF(0, 4))},
		{name: "image after its thumbnail", content: string(testutil.BuildTIFF(1, 0)), want: true},
		{name: "big-endian page", content: bigEndian([2]byte{newSubfileType, 0}), want: true},
		{name: "big-endian thumbnail", content: bigEndian([2]byte{newSubfileType, 1})},
		{name: "thumbnail after another tag", content: bigEndian([2]byte{processingSoftware, 0}, [2]byte{newSubfileType, 1})},
		{name: "page in the older form", content: bigEndian([2]byte{subfileType, 3}), want: true},
		{name: "thumbnail in the older form", content: bigEndian([2]byte{subfileType, 2})},
		{name: "page without any of these tags", content: bigEndian([2]byte{processingSoftware, 1}), want: true},
		{name: "last page without an end of list", content: string(twoPages[:len(twoPages)-4]), want: true},
		{name: "page linking to itself", content: linkLast(testutil.BuildTIFF(0), first)},
		{name: "thumbnail linking to the page", content: linkLast(testutil.BuildTIFF(0, 1), first)},
		{name: "thumbnail linking to itself", content: linkLast(testutil.BuildTIFF(0, 1), second), want: true},
		{name: "second page missing", content: string(testutil.BuildTIFF(0, 0)[:first+imageSize])},
		{name: "JPEG", content: string(testutil.BuildJPEG(8, 8))},
		{name: "empty"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			require.Equal(t, tt.want, hasMoreTIFFPages(strings.NewReader(tt.content)))
		})
	}
}

// TestCreateAttachmentRejectsVideoMetadataOnReencodedImage checks that an image
// declared as a video passes type validation, but is rejected once EXIF
// stripping re-encodes it as an image.
func TestCreateAttachmentRejectsVideoMetadataOnReencodedImage(t *testing.T) {
	svc := newIntegrationService(t)
	ctx := context.Background()
	user := createSpaceTestUser(ctx, t, svc, "exif-video", store.RoleUser)

	_, err := svc.CreateAttachment(userCtx(ctx, user.ID), &apipb.CreateAttachmentRequest{Attachment: &apipb.Attachment{
		Filename: "clip.mp4", Type: "video/mp4", Content: jpegWithExifMarker(t),
		MediaMetadata: &apipb.MediaMetadata{
			Details: &apipb.MediaMetadata_Video{Video: &apipb.VideoMetadata{DurationSeconds: new(12.5)}},
		},
	}})
	require.Equal(t, codes.InvalidArgument, status.Code(err))

	rows, err := svc.Store.ListAttachments(ctx, &store.FindAttachment{})
	require.NoError(t, err)
	require.Empty(t, rows)
}
