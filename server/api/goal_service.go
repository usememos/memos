package api

import (
	"context"
	"database/sql"
	"time"

	"github.com/lithammer/shortuuid/v4"
	"github.com/pkg/errors"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"

	coregoal "github.com/usememos/memos/core/goal"
	apipb "github.com/usememos/memos/proto/gen/api"
	"github.com/usememos/memos/store"
)

func (s *APIService) requireCurrentGoalUser(ctx context.Context) (*store.User, error) {
	user, err := s.fetchCurrentUser(ctx)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get current user: %v", err)
	}
	if user == nil {
		return nil, status.Error(codes.Unauthenticated, "user not authenticated")
	}
	return user, nil
}

func (s *APIService) resolveOwnedGoal(ctx context.Context, name string, currentUser *store.User) (*store.Goal, error) {
	uid, err := ExtractGoalUIDFromName(name)
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid goal name: %v", err)
	}
	goal, err := s.Store.GetGoal(ctx, &store.FindGoal{UID: &uid, CreatorID: &currentUser.ID})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to get goal: %v", err)
	}
	if goal == nil {
		return nil, status.Error(codes.NotFound, "goal not found")
	}
	return goal, nil
}

func parseGoalRefDate(raw string) (time.Time, error) {
	if raw == "" {
		now := time.Now().UTC()
		return time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC), nil
	}
	return coregoal.ParseDate(raw)
}

func (s *APIService) computeGoalStats(ctx context.Context, goalID int32, refDate time.Time) (coregoal.Stats, error) {
	completions, err := s.Store.ListGoalCompletions(ctx, &store.FindGoalCompletion{GoalID: &goalID})
	if err != nil {
		return coregoal.Stats{}, err
	}
	dates := make([]string, 0, len(completions))
	for _, c := range completions {
		dates = append(dates, c.CompletedDate)
	}
	return coregoal.ComputeStats(dates, refDate), nil
}

// ListGoals lists the authenticated caller's daily goals along with computed streak statistics.
func (s *APIService) ListGoals(ctx context.Context, req *apipb.ListGoalsRequest) (*apipb.ListGoalsResponse, error) {
	currentUser, err := s.requireCurrentGoalUser(ctx)
	if err != nil {
		return nil, err
	}

	refDate, err := parseGoalRefDate(req.GetDate())
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid date: %v", err)
	}

	rowStatus := store.Normal
	if req.GetState() != apipb.State_STATE_UNSPECIFIED {
		rowStatus = convertStateToStore(req.GetState())
	}

	goals, err := s.Store.ListGoals(ctx, &store.FindGoal{
		CreatorID: &currentUser.ID,
		RowStatus: &rowStatus,
	})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list goals: %v", err)
	}

	response := &apipb.ListGoalsResponse{
		Goals: make([]*apipb.Goal, 0, len(goals)),
	}
	if len(goals) == 0 {
		return response, nil
	}

	goalIDs := make([]int32, 0, len(goals))
	for _, g := range goals {
		goalIDs = append(goalIDs, g.ID)
	}
	completions, err := s.Store.ListGoalCompletions(ctx, &store.FindGoalCompletion{
		CreatorID: &currentUser.ID,
		GoalIDs:   goalIDs,
	})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list goal completions: %v", err)
	}

	datesByGoal := make(map[int32][]string, len(goals))
	for _, c := range completions {
		datesByGoal[c.GoalID] = append(datesByGoal[c.GoalID], c.CompletedDate)
	}

	for _, g := range goals {
		stats := coregoal.ComputeStats(datesByGoal[g.ID], refDate)
		response.Goals = append(response.Goals, convertGoalFromStore(g, stats))
	}
	return response, nil
}

// CreateGoal creates a new recurring daily goal for the authenticated caller.
func (s *APIService) CreateGoal(ctx context.Context, req *apipb.CreateGoalRequest) (*apipb.Goal, error) {
	currentUser, err := s.requireCurrentGoalUser(ctx)
	if err != nil {
		return nil, err
	}
	if req.GetGoal() == nil {
		return nil, status.Error(codes.InvalidArgument, "goal is required")
	}

	title, err := coregoal.NormalizeTitle(req.GetGoal().GetTitle())
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "%v", err)
	}

	now := time.Now().Unix()
	created, err := s.Store.CreateGoal(ctx, &store.Goal{
		UID:       shortuuid.New(),
		CreatorID: currentUser.ID,
		Title:     title,
		SortOrder: req.GetGoal().GetSortOrder(),
		RowStatus: store.Normal,
		CreatedTs: now,
		UpdatedTs: now,
	})
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, status.Error(codes.Unauthenticated, "user not found")
		}
		return nil, status.Errorf(codes.Internal, "failed to create goal: %v", err)
	}
	return convertGoalFromStore(created, coregoal.Stats{}), nil
}

// UpdateGoal updates a daily goal's title, sort order, or state.
func (s *APIService) UpdateGoal(ctx context.Context, req *apipb.UpdateGoalRequest) (*apipb.Goal, error) {
	currentUser, err := s.requireCurrentGoalUser(ctx)
	if err != nil {
		return nil, err
	}
	if req.GetGoal() == nil || req.GetUpdateMask() == nil || len(req.GetUpdateMask().GetPaths()) == 0 {
		return nil, status.Error(codes.InvalidArgument, "goal and update_mask are required")
	}

	existing, err := s.resolveOwnedGoal(ctx, req.GetGoal().GetName(), currentUser)
	if err != nil {
		return nil, err
	}

	update := &store.UpdateGoal{ID: existing.ID}
	for _, path := range req.GetUpdateMask().GetPaths() {
		switch path {
		case "title":
			title, err := coregoal.NormalizeTitle(req.GetGoal().GetTitle())
			if err != nil {
				return nil, status.Errorf(codes.InvalidArgument, "%v", err)
			}
			update.Title = &title
		case "sort_order":
			sortOrder := req.GetGoal().GetSortOrder()
			update.SortOrder = &sortOrder
		case "state":
			state := req.GetGoal().GetState()
			if state != apipb.State_NORMAL && state != apipb.State_ARCHIVED {
				return nil, status.Error(codes.InvalidArgument, "state must be NORMAL or ARCHIVED")
			}
			rowStatus := convertStateToStore(state)
			update.RowStatus = &rowStatus
		default:
			return nil, status.Errorf(codes.InvalidArgument, "unsupported update_mask path %q", path)
		}
	}

	updated, err := s.Store.UpdateGoal(ctx, update)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to update goal: %v", err)
	}
	if updated == nil {
		return nil, status.Error(codes.NotFound, "goal not found")
	}

	refDate, _ := parseGoalRefDate("")
	stats, err := s.computeGoalStats(ctx, updated.ID, refDate)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to compute goal stats: %v", err)
	}
	return convertGoalFromStore(updated, stats), nil
}

// DeleteGoal permanently deletes a daily goal and its completion history.
func (s *APIService) DeleteGoal(ctx context.Context, req *apipb.DeleteGoalRequest) (*emptypb.Empty, error) {
	currentUser, err := s.requireCurrentGoalUser(ctx)
	if err != nil {
		return nil, err
	}
	existing, err := s.resolveOwnedGoal(ctx, req.GetName(), currentUser)
	if err != nil {
		return nil, err
	}
	if err := s.Store.DeleteGoal(ctx, &store.DeleteGoal{ID: existing.ID}); err != nil {
		return nil, status.Errorf(codes.Internal, "failed to delete goal: %v", err)
	}
	return &emptypb.Empty{}, nil
}

// SetGoalCompletion marks or unmarks a daily goal as completed for a local calendar date.
func (s *APIService) SetGoalCompletion(ctx context.Context, req *apipb.SetGoalCompletionRequest) (*apipb.SetGoalCompletionResponse, error) {
	currentUser, err := s.requireCurrentGoalUser(ctx)
	if err != nil {
		return nil, err
	}
	existing, err := s.resolveOwnedGoal(ctx, req.GetName(), currentUser)
	if err != nil {
		return nil, err
	}

	refDate, err := coregoal.ParseDate(req.GetDate())
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "%v", err)
	}

	if err := s.Store.SetGoalCompletion(ctx, existing.ID, req.GetDate(), req.GetCompleted(), time.Now().Unix()); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, status.Error(codes.NotFound, "goal not found")
		}
		return nil, status.Errorf(codes.Internal, "failed to update goal completion: %v", err)
	}

	stats, err := s.computeGoalStats(ctx, existing.ID, refDate)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to compute goal stats: %v", err)
	}
	return &apipb.SetGoalCompletionResponse{
		Goal:      convertGoalFromStore(existing, stats),
		Date:      req.GetDate(),
		Completed: req.GetCompleted(),
	}, nil
}

// ListGoalCompletions lists completion records for the authenticated caller's goals within an inclusive date range.
func (s *APIService) ListGoalCompletions(ctx context.Context, req *apipb.ListGoalCompletionsRequest) (*apipb.ListGoalCompletionsResponse, error) {
	currentUser, err := s.requireCurrentGoalUser(ctx)
	if err != nil {
		return nil, err
	}

	startDate, err := coregoal.ParseDate(req.GetStartDate())
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid start_date: %v", err)
	}
	endDate, err := coregoal.ParseDate(req.GetEndDate())
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "invalid end_date: %v", err)
	}
	if endDate.Before(startDate) {
		return nil, status.Error(codes.InvalidArgument, "end_date must be on or after start_date")
	}

	startStr := req.GetStartDate()
	endStr := req.GetEndDate()
	find := &store.FindGoalCompletion{
		CreatorID: &currentUser.ID,
		StartDate: &startStr,
		EndDate:   &endStr,
	}

	if req.GetGoal() != "" {
		existing, err := s.resolveOwnedGoal(ctx, req.GetGoal(), currentUser)
		if err != nil {
			return nil, err
		}
		find.GoalID = &existing.ID
	}

	goals, err := s.Store.ListGoals(ctx, &store.FindGoal{CreatorID: &currentUser.ID})
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list goals: %v", err)
	}
	goalUIDByID := make(map[int32]string, len(goals))
	for _, g := range goals {
		goalUIDByID[g.ID] = g.UID
	}

	completions, err := s.Store.ListGoalCompletions(ctx, find)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "failed to list goal completions: %v", err)
	}

	response := &apipb.ListGoalCompletionsResponse{
		Completions: make([]*apipb.GoalCompletion, 0, len(completions)),
	}
	for _, c := range completions {
		if _, ok := goalUIDByID[c.GoalID]; !ok {
			continue
		}
		response.Completions = append(response.Completions, convertGoalCompletionFromStore(c, goalUIDByID))
	}
	return response, nil
}
