package api

import (
	"bytes"
	"context"
	"image/color"
	"image/jpeg"
	"testing"

	"github.com/disintegration/imaging"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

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
