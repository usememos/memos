package test

import (
	"context"
	"math"
	"testing"

	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/fieldmaskpb"

	"github.com/usememos/memos/core/memoexport"
	apipb "github.com/usememos/memos/proto/gen/api"
	storepb "github.com/usememos/memos/proto/gen/store"
	"github.com/usememos/memos/store"
)

func TestMemoLocationValidation(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	ctx := context.Background()
	user, err := ts.CreateRegularUser(ctx, "location-user")
	require.NoError(t, err)
	userCtx := ts.CreateUserContext(ctx, user.ID)

	tests := []struct {
		name      string
		latitude  float64
		longitude float64
		wantCode  codes.Code
	}{
		{name: "valid", latitude: 48.2, longitude: 16.37, wantCode: codes.OK},
		{name: "boundary", latitude: 90, longitude: 180, wantCode: codes.OK},
		{name: "boundary negative", latitude: -90, longitude: -180, wantCode: codes.OK},
		{name: "latitude above range", latitude: 91, longitude: 0, wantCode: codes.InvalidArgument},
		{name: "latitude below range", latitude: -91, longitude: 0, wantCode: codes.InvalidArgument},
		{name: "longitude above range", latitude: 0, longitude: 181, wantCode: codes.InvalidArgument},
		{name: "longitude below range", latitude: 0, longitude: -181, wantCode: codes.InvalidArgument},
		{name: "NaN latitude", latitude: math.NaN(), longitude: 0, wantCode: codes.InvalidArgument},
		{name: "NaN longitude", latitude: 0, longitude: math.NaN(), wantCode: codes.InvalidArgument},
		{name: "+Inf latitude", latitude: math.Inf(1), longitude: 0, wantCode: codes.InvalidArgument},
		{name: "-Inf longitude", latitude: 0, longitude: math.Inf(-1), wantCode: codes.InvalidArgument},
	}

	for _, tc := range tests {
		t.Run("create/"+tc.name, func(t *testing.T) {
			_, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
				Memo: &apipb.Memo{
					Content:    "location test",
					Visibility: apipb.Visibility_PRIVATE,
					Location:   &apipb.Location{Latitude: tc.latitude, Longitude: tc.longitude},
				},
			})
			require.Equal(t, tc.wantCode, status.Code(err), "error: %v", err)
		})

		t.Run("update/"+tc.name, func(t *testing.T) {
			memo, err := ts.Service.CreateMemo(userCtx, &apipb.CreateMemoRequest{
				Memo: &apipb.Memo{
					Content:    "location update test",
					Visibility: apipb.Visibility_PRIVATE,
				},
			})
			require.NoError(t, err)
			_, err = ts.Service.UpdateMemo(userCtx, &apipb.UpdateMemoRequest{
				Memo: &apipb.Memo{
					Name:     memo.Name,
					Location: &apipb.Location{Latitude: tc.latitude, Longitude: tc.longitude},
				},
				UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"location"}},
			})
			require.Equal(t, tc.wantCode, status.Code(err), "error: %v", err)
		})
	}
}

func TestWriteMemoExportSkipsInvalidStoredLocation(t *testing.T) {
	ts := NewTestService(t)
	defer ts.Cleanup()
	ctx := context.Background()
	user, err := ts.CreateRegularUser(ctx, "legacy-location-user")
	require.NoError(t, err)

	// Seed an invalid row directly through the store, bypassing API validation,
	// as if it had been written before the validation fix.
	_, err = ts.Store.CreateMemo(ctx, &store.Memo{
		UID:        "legacy00001",
		CreatorID:  user.ID,
		Content:    "legacy memo with bad coordinates",
		Visibility: store.Private,
		Payload: &storepb.MemoPayload{
			Location: &storepb.MemoPayload_Location{Placeholder: "Nowhere", Latitude: 100, Longitude: 0},
		},
	})
	require.NoError(t, err)
	_, err = ts.Store.CreateMemo(ctx, &store.Memo{
		UID:        "legacy00002",
		CreatorID:  user.ID,
		Content:    "legacy memo with NaN coordinates",
		Visibility: store.Private,
		Payload: &storepb.MemoPayload{
			Location: &storepb.MemoPayload_Location{Placeholder: "NaN", Latitude: math.NaN(), Longitude: 0},
		},
	})
	require.NoError(t, err)
	_, err = ts.Store.CreateMemo(ctx, &store.Memo{
		UID:        "valid000001",
		CreatorID:  user.ID,
		Content:    "valid memo with good coordinates",
		Visibility: store.Private,
		Payload: &storepb.MemoPayload{
			Location: &storepb.MemoPayload_Location{Placeholder: "Vienna", Latitude: 48.2, Longitude: 16.37},
		},
	})
	require.NoError(t, err)

	archive := exportArchive(t, ts, user)
	byUID := archiveMemosByUID(archive)
	require.Contains(t, byUID, "legacy00001")
	require.Contains(t, byUID, "legacy00002")
	require.Contains(t, byUID, "valid000001")
	require.Nil(t, byUID["legacy00001"].Location)
	require.Nil(t, byUID["legacy00002"].Location)
	require.Equal(t, &memoexport.Location{Placeholder: "Vienna", Latitude: 48.2, Longitude: 16.37}, byUID["valid000001"].Location)
}
