package store

import (
	"context"

	"github.com/pkg/errors"
)

// Goal represents a recurring daily goal belonging to one user.
type Goal struct {
	ID int32

	// UID is the unique public identifier used in goals/{uid} resource names.
	UID       string
	CreatorID int32
	Title     string
	SortOrder int32
	RowStatus RowStatus
	CreatedTs int64
	UpdatedTs int64
}

// GoalCompletion records that a goal was completed on a local calendar date.
type GoalCompletion struct {
	GoalID        int32
	CompletedDate string
	CompletedTs   int64
}

// FindGoal selects daily goals ordered by sort_order ascending, then id ascending.
type FindGoal struct {
	ID        *int32
	UID       *string
	CreatorID *int32
	RowStatus *RowStatus
}

// UpdateGoal updates mutable fields on an existing daily goal.
type UpdateGoal struct {
	ID        int32
	Title     *string
	SortOrder *int32
	RowStatus *RowStatus
	UpdatedTs *int64
}

// DeleteGoal identifies the daily goal to delete.
type DeleteGoal struct {
	ID int32
}

// FindGoalCompletion selects completion records ordered by completed_date ascending.
type FindGoalCompletion struct {
	CreatorID *int32
	GoalID    *int32
	GoalIDs   []int32
	StartDate *string
	EndDate   *string
}

// CreateGoal creates a new daily goal.
func (s *Store) CreateGoal(ctx context.Context, create *Goal) (*Goal, error) {
	if create == nil || create.UID == "" || create.CreatorID == 0 || create.Title == "" {
		return nil, errors.New("goal needs a UID, creator ID, and title")
	}
	if create.RowStatus == "" {
		create.RowStatus = Normal
	}
	return s.driver.CreateGoal(ctx, create)
}

// ListGoals lists daily goals matching find.
func (s *Store) ListGoals(ctx context.Context, find *FindGoal) ([]*Goal, error) {
	if find == nil {
		find = &FindGoal{}
	}
	return s.driver.ListGoals(ctx, find)
}

// GetGoal returns the first daily goal matching find, or nil when none matches.
func (s *Store) GetGoal(ctx context.Context, find *FindGoal) (*Goal, error) {
	goals, err := s.ListGoals(ctx, find)
	if err != nil {
		return nil, err
	}
	if len(goals) == 0 {
		return nil, nil
	}
	return goals[0], nil
}

// UpdateGoal updates a daily goal.
func (s *Store) UpdateGoal(ctx context.Context, update *UpdateGoal) (*Goal, error) {
	if update == nil || update.ID == 0 {
		return nil, errors.New("goal update needs a goal ID")
	}
	return s.driver.UpdateGoal(ctx, update)
}

// DeleteGoal deletes a daily goal and its completion history.
func (s *Store) DeleteGoal(ctx context.Context, delete *DeleteGoal) error {
	if delete == nil || delete.ID == 0 {
		return errors.New("goal delete needs a goal ID")
	}
	return s.driver.DeleteGoal(ctx, delete)
}

// SetGoalCompletion marks or unmarks a goal completion on completedDate (YYYY-MM-DD).
func (s *Store) SetGoalCompletion(ctx context.Context, goalID int32, completedDate string, completed bool, completedTs int64) error {
	if goalID == 0 || completedDate == "" {
		return errors.New("goal completion needs a goal ID and date")
	}
	return s.driver.SetGoalCompletion(ctx, goalID, completedDate, completed, completedTs)
}

// ListGoalCompletions lists goal completion records matching find.
func (s *Store) ListGoalCompletions(ctx context.Context, find *FindGoalCompletion) ([]*GoalCompletion, error) {
	if find == nil {
		find = &FindGoalCompletion{}
	}
	return s.driver.ListGoalCompletions(ctx, find)
}
