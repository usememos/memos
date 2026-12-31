package api

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/fieldmaskpb"

	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/store"
)

func createGoalTestUser(ctx context.Context, t *testing.T, service *APIService, username string) *store.User {
	t.Helper()
	user, err := service.Store.CreateUser(ctx, &store.User{
		Username: username,
		Role:     store.RoleUser,
		Email:    username + "@example.com",
	})
	require.NoError(t, err)
	return user
}

func TestGoalServiceCRUDAndStreaks(t *testing.T) {
	ctx := context.Background()
	service := newIntegrationService(t)
	alice := createGoalTestUser(ctx, t, service, "goal-alice")
	bob := createGoalTestUser(ctx, t, service, "goal-bob")
	aliceCtx := userCtx(ctx, alice.ID)
	bobCtx := userCtx(ctx, bob.ID)

	// Unauthenticated requests are rejected.
	_, err := service.ListGoals(ctx, &apipb.ListGoalsRequest{})
	require.Equal(t, codes.Unauthenticated, status.Code(err))

	// Invalid title rejected.
	_, err = service.CreateGoal(aliceCtx, &apipb.CreateGoalRequest{
		Goal: &apipb.Goal{Title: "   "},
	})
	require.Equal(t, codes.InvalidArgument, status.Code(err))

	// Create goal.
	created, err := service.CreateGoal(aliceCtx, &apipb.CreateGoalRequest{
		Goal: &apipb.Goal{Title: "  Read 20 pages  ", SortOrder: 1},
	})
	require.NoError(t, err)
	require.Equal(t, "Read 20 pages", created.Title)
	require.Equal(t, int32(1), created.SortOrder)
	require.Equal(t, apipb.State_NORMAL, created.State)
	require.True(t, len(created.Name) > len(GoalNamePrefix))

	// Ownership isolation: Bob cannot see, update, complete, or delete Alice's goal.
	bobList, err := service.ListGoals(bobCtx, &apipb.ListGoalsRequest{})
	require.NoError(t, err)
	require.Empty(t, bobList.Goals)

	_, err = service.UpdateGoal(bobCtx, &apipb.UpdateGoalRequest{
		Goal:       &apipb.Goal{Name: created.Name, Title: "Hijacked"},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"title"}},
	})
	require.Equal(t, codes.NotFound, status.Code(err))

	_, err = service.SetGoalCompletion(bobCtx, &apipb.SetGoalCompletionRequest{
		Name:      created.Name,
		Date:      "2026-12-31",
		Completed: true,
	})
	require.Equal(t, codes.NotFound, status.Code(err))

	_, err = service.DeleteGoal(bobCtx, &apipb.DeleteGoalRequest{Name: created.Name})
	require.Equal(t, codes.NotFound, status.Code(err))

	// Mark completions across consecutive days (idempotent).
	for _, date := range []string{"2026-12-29", "2026-12-30", "2026-12-30", "2026-12-31"} {
		resp, err := service.SetGoalCompletion(aliceCtx, &apipb.SetGoalCompletionRequest{
			Name:      created.Name,
			Date:      date,
			Completed: true,
		})
		require.NoError(t, err)
		require.True(t, resp.Completed)
	}

	listResp, err := service.ListGoals(aliceCtx, &apipb.ListGoalsRequest{Date: "2026-12-31"})
	require.NoError(t, err)
	require.Len(t, listResp.Goals, 1)
	require.Equal(t, int32(3), listResp.Goals[0].CurrentStreak)
	require.Equal(t, int32(3), listResp.Goals[0].LongestStreak)
	require.Equal(t, int32(3), listResp.Goals[0].TotalCompletions)

	// Uncheck middle day breaks current streak to 1.
	_, err = service.SetGoalCompletion(aliceCtx, &apipb.SetGoalCompletionRequest{
		Name:      created.Name,
		Date:      "2026-12-30",
		Completed: false,
	})
	require.NoError(t, err)

	completionsResp, err := service.ListGoalCompletions(aliceCtx, &apipb.ListGoalCompletionsRequest{
		StartDate: "2026-12-01",
		EndDate:   "2026-12-31",
	})
	require.NoError(t, err)
	require.Len(t, completionsResp.Completions, 2)
	require.Equal(t, "2026-12-29", completionsResp.Completions[0].Date)
	require.Equal(t, "2026-12-31", completionsResp.Completions[1].Date)

	// Invalid date range rejected.
	_, err = service.ListGoalCompletions(aliceCtx, &apipb.ListGoalCompletionsRequest{
		StartDate: "2026-12-31",
		EndDate:   "2026-12-01",
	})
	require.Equal(t, codes.InvalidArgument, status.Code(err))

	// Invalid state enum rejected.
	_, err = service.UpdateGoal(aliceCtx, &apipb.UpdateGoalRequest{
		Goal:       &apipb.Goal{Name: created.Name, State: apipb.State(99)},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"state"}},
	})
	require.Equal(t, codes.InvalidArgument, status.Code(err))

	// Archive and verify state filtering.
	updated, err := service.UpdateGoal(aliceCtx, &apipb.UpdateGoalRequest{
		Goal:       &apipb.Goal{Name: created.Name, Title: "Read 30 pages", State: apipb.State_ARCHIVED},
		UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"title", "state"}},
	})
	require.NoError(t, err)
	require.Equal(t, "Read 30 pages", updated.Title)
	require.Equal(t, apipb.State_ARCHIVED, updated.State)

	normalList, err := service.ListGoals(aliceCtx, &apipb.ListGoalsRequest{State: apipb.State_NORMAL})
	require.NoError(t, err)
	require.Empty(t, normalList.Goals)

	archivedList, err := service.ListGoals(aliceCtx, &apipb.ListGoalsRequest{State: apipb.State_ARCHIVED})
	require.NoError(t, err)
	require.Len(t, archivedList.Goals, 1)

	// Delete removes goal and its completions.
	_, err = service.DeleteGoal(aliceCtx, &apipb.DeleteGoalRequest{Name: created.Name})
	require.NoError(t, err)

	afterDelete, err := service.ListGoalCompletions(aliceCtx, &apipb.ListGoalCompletionsRequest{
		StartDate: "2026-12-01",
		EndDate:   "2026-12-31",
	})
	require.NoError(t, err)
	require.Empty(t, afterDelete.Completions)

	// Deleting a user removes their daily goals and completions.
	charlie := createGoalTestUser(ctx, t, service, "goal-charlie")
	charlieCtx := userCtx(ctx, charlie.ID)
	charlieGoal, err := service.CreateGoal(charlieCtx, &apipb.CreateGoalRequest{
		Goal: &apipb.Goal{Title: "Walk 10k steps"},
	})
	require.NoError(t, err)
	_, err = service.SetGoalCompletion(charlieCtx, &apipb.SetGoalCompletionRequest{
		Name:      charlieGoal.Name,
		Date:      "2026-12-31",
		Completed: true,
	})
	require.NoError(t, err)

	charlieGoals, err := service.Store.ListGoals(ctx, &store.FindGoal{CreatorID: &charlie.ID})
	require.NoError(t, err)
	require.Len(t, charlieGoals, 1)
	charlieGoalID := charlieGoals[0].ID

	_, err = service.Store.DeleteUser(ctx, &store.DeleteUser{ID: charlie.ID})
	require.NoError(t, err)

	remainingGoals, err := service.Store.ListGoals(ctx, &store.FindGoal{CreatorID: &charlie.ID})
	require.NoError(t, err)
	require.Empty(t, remainingGoals)

	var remainingCompletionCount int
	err = service.Store.GetDriver().GetDB().QueryRowContext(
		ctx,
		"SELECT COUNT(*) FROM daily_goal_completion WHERE goal_id = ?",
		charlieGoalID,
	).Scan(&remainingCompletionCount)
	require.NoError(t, err)
	require.Zero(t, remainingCompletionCount)
}
