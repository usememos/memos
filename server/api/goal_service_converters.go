package api

import (
	"time"

	"google.golang.org/protobuf/types/known/timestamppb"

	coregoal "github.com/usememos/memos/core/goal"
	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/store"
)

func buildGoalName(uid string) string {
	return GoalNamePrefix + uid
}

func convertGoalFromStore(g *store.Goal, stats coregoal.Stats) *apipb.Goal {
	return &apipb.Goal{
		Name:             buildGoalName(g.UID),
		Title:            g.Title,
		SortOrder:        g.SortOrder,
		State:            convertStateFromStore(g.RowStatus),
		CreateTime:       timestamppb.New(time.Unix(g.CreatedTs, 0)),
		UpdateTime:       timestamppb.New(time.Unix(g.UpdatedTs, 0)),
		CurrentStreak:    stats.CurrentStreak,
		LongestStreak:    stats.LongestStreak,
		TotalCompletions: stats.TotalCompletions,
	}
}

func convertGoalCompletionFromStore(c *store.GoalCompletion, goalUIDByID map[int32]string) *apipb.GoalCompletion {
	uid := goalUIDByID[c.GoalID]
	return &apipb.GoalCompletion{
		Goal:         buildGoalName(uid),
		Date:         c.CompletedDate,
		CompleteTime: timestamppb.New(time.Unix(c.CompletedTs, 0)),
	}
}
