package postgres

import (
	"context"
	"database/sql"
	"strings"
	"time"

	"github.com/pkg/errors"

	"github.com/usememos/memos/store"
)

func (d *DB) CreateGoal(ctx context.Context, create *store.Goal) (*store.Goal, error) {
	now := time.Now().Unix()
	if create.CreatedTs == 0 {
		create.CreatedTs = now
	}
	if create.UpdatedTs == 0 {
		create.UpdatedTs = now
	}

	tx, err := d.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, errors.Wrap(err, "failed to begin transaction for create daily goal")
	}
	defer func() { _ = tx.Rollback() }()

	var creatorID int32
	if err := tx.QueryRowContext(ctx, `SELECT id FROM "user" WHERE id = $1 FOR UPDATE`, create.CreatorID).Scan(&creatorID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, sql.ErrNoRows
		}
		return nil, errors.Wrap(err, "failed to verify daily goal creator exists")
	}

	var id int32
	stmt := `INSERT INTO daily_goal (uid, creator_id, title, sort_order, row_status, created_ts, updated_ts)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		RETURNING id`
	if err := tx.QueryRowContext(
		ctx,
		stmt,
		create.UID,
		create.CreatorID,
		create.Title,
		create.SortOrder,
		create.RowStatus,
		create.CreatedTs,
		create.UpdatedTs,
	).Scan(&id); err != nil {
		return nil, errors.Wrap(err, "failed to create daily goal")
	}
	if err := tx.Commit(); err != nil {
		return nil, errors.Wrap(err, "failed to commit create daily goal")
	}
	create.ID = id
	return create, nil
}

func (d *DB) ListGoals(ctx context.Context, find *store.FindGoal) ([]*store.Goal, error) {
	where, args := []string{"1 = 1"}, []any{}
	if find.ID != nil {
		args = append(args, *find.ID)
		where = append(where, "id = "+placeholder(len(args)))
	}
	if find.UID != nil {
		args = append(args, *find.UID)
		where = append(where, "uid = "+placeholder(len(args)))
	}
	if find.CreatorID != nil {
		args = append(args, *find.CreatorID)
		where = append(where, "creator_id = "+placeholder(len(args)))
	}
	if find.RowStatus != nil {
		args = append(args, *find.RowStatus)
		where = append(where, "row_status = "+placeholder(len(args)))
	}

	query := `SELECT id, uid, creator_id, title, sort_order, row_status, created_ts, updated_ts
		FROM daily_goal
		WHERE ` + strings.Join(where, " AND ") + `
		ORDER BY sort_order ASC, id ASC`
	rows, err := d.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, errors.Wrap(err, "failed to list daily goals")
	}
	defer rows.Close()

	list := []*store.Goal{}
	for rows.Next() {
		goal := &store.Goal{}
		if err := rows.Scan(
			&goal.ID,
			&goal.UID,
			&goal.CreatorID,
			&goal.Title,
			&goal.SortOrder,
			&goal.RowStatus,
			&goal.CreatedTs,
			&goal.UpdatedTs,
		); err != nil {
			return nil, errors.Wrap(err, "failed to scan daily goal")
		}
		list = append(list, goal)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Wrap(err, "failed to list daily goals")
	}
	return list, nil
}

func (d *DB) UpdateGoal(ctx context.Context, update *store.UpdateGoal) (*store.Goal, error) {
	set, args := []string{}, []any{}
	if update.Title != nil {
		args = append(args, *update.Title)
		set = append(set, "title = "+placeholder(len(args)))
	}
	if update.SortOrder != nil {
		args = append(args, *update.SortOrder)
		set = append(set, "sort_order = "+placeholder(len(args)))
	}
	if update.RowStatus != nil {
		args = append(args, *update.RowStatus)
		set = append(set, "row_status = "+placeholder(len(args)))
	}
	updatedTs := time.Now().Unix()
	if update.UpdatedTs != nil {
		updatedTs = *update.UpdatedTs
	}
	args = append(args, updatedTs)
	set = append(set, "updated_ts = "+placeholder(len(args)))
	args = append(args, update.ID)

	stmt := "UPDATE daily_goal SET " + strings.Join(set, ", ") + " WHERE id = " + placeholder(len(args))
	if _, err := d.db.ExecContext(ctx, stmt, args...); err != nil {
		return nil, errors.Wrap(err, "failed to update daily goal")
	}
	id := update.ID
	goals, err := d.ListGoals(ctx, &store.FindGoal{ID: &id})
	if err != nil {
		return nil, err
	}
	if len(goals) == 0 {
		return nil, nil
	}
	return goals[0], nil
}

func (d *DB) DeleteGoal(ctx context.Context, delete *store.DeleteGoal) error {
	tx, err := d.db.BeginTx(ctx, nil)
	if err != nil {
		return errors.Wrap(err, "failed to begin transaction for delete daily goal")
	}
	defer func() { _ = tx.Rollback() }()

	// Lock the goal row before deleting completions to match SetGoalCompletion's lock order.
	var goalID int32
	if err := tx.QueryRowContext(ctx, "SELECT id FROM daily_goal WHERE id = $1 FOR UPDATE", delete.ID).Scan(&goalID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return errors.Wrap(err, "failed to lock daily goal for delete")
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM daily_goal_completion WHERE goal_id = $1", delete.ID); err != nil {
		return errors.Wrap(err, "failed to delete daily goal completions")
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM daily_goal WHERE id = $1", delete.ID); err != nil {
		return errors.Wrap(err, "failed to delete daily goal")
	}
	if err := tx.Commit(); err != nil {
		return errors.Wrap(err, "failed to commit delete daily goal")
	}
	return nil
}

func (d *DB) SetGoalCompletion(ctx context.Context, goalID int32, completedDate string, completed bool, completedTs int64) error {
	if completed {
		if completedTs == 0 {
			completedTs = time.Now().Unix()
		}
		tx, err := d.db.BeginTx(ctx, nil)
		if err != nil {
			return errors.Wrap(err, "failed to begin transaction for daily goal completion")
		}
		defer func() { _ = tx.Rollback() }()

		var exists int
		if err := tx.QueryRowContext(ctx, "SELECT 1 FROM daily_goal WHERE id = $1 FOR UPDATE", goalID).Scan(&exists); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return sql.ErrNoRows
			}
			return errors.Wrap(err, "failed to verify daily goal exists")
		}
		stmt := `INSERT INTO daily_goal_completion (goal_id, completed_date, completed_ts)
			VALUES ($1, $2, $3)
			ON CONFLICT(goal_id, completed_date) DO NOTHING`
		if _, err := tx.ExecContext(ctx, stmt, goalID, completedDate, completedTs); err != nil {
			return errors.Wrap(err, "failed to insert daily goal completion")
		}
		if err := tx.Commit(); err != nil {
			return errors.Wrap(err, "failed to commit daily goal completion")
		}
		return nil
	}

	if _, err := d.db.ExecContext(ctx, "DELETE FROM daily_goal_completion WHERE goal_id = $1 AND completed_date = $2", goalID, completedDate); err != nil {
		return errors.Wrap(err, "failed to delete daily goal completion")
	}
	return nil
}

func (d *DB) ListGoalCompletions(ctx context.Context, find *store.FindGoalCompletion) ([]*store.GoalCompletion, error) {
	where, args := []string{"1 = 1"}, []any{}
	if find.CreatorID != nil {
		args = append(args, *find.CreatorID)
		where = append(where, "g.creator_id = "+placeholder(len(args)))
	}
	if find.GoalID != nil {
		args = append(args, *find.GoalID)
		where = append(where, "c.goal_id = "+placeholder(len(args)))
	}
	if find.GoalIDs != nil {
		if len(find.GoalIDs) == 0 {
			return []*store.GoalCompletion{}, nil
		}
		list := make([]string, 0, len(find.GoalIDs))
		for _, id := range find.GoalIDs {
			args = append(args, id)
			list = append(list, placeholder(len(args)))
		}
		where = append(where, "c.goal_id IN ("+strings.Join(list, ", ")+")")
	}
	if find.StartDate != nil {
		args = append(args, *find.StartDate)
		where = append(where, "c.completed_date >= "+placeholder(len(args)))
	}
	if find.EndDate != nil {
		args = append(args, *find.EndDate)
		where = append(where, "c.completed_date <= "+placeholder(len(args)))
	}

	query := `SELECT c.goal_id, c.completed_date, c.completed_ts
		FROM daily_goal_completion c
		JOIN daily_goal g ON g.id = c.goal_id
		WHERE ` + strings.Join(where, " AND ") + `
		ORDER BY c.completed_date ASC, c.goal_id ASC`
	rows, err := d.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, errors.Wrap(err, "failed to list daily goal completions")
	}
	defer rows.Close()

	list := []*store.GoalCompletion{}
	for rows.Next() {
		item := &store.GoalCompletion{}
		if err := rows.Scan(&item.GoalID, &item.CompletedDate, &item.CompletedTs); err != nil {
			return nil, errors.Wrap(err, "failed to scan daily goal completion")
		}
		list = append(list, item)
	}
	if err := rows.Err(); err != nil {
		return nil, errors.Wrap(err, "failed to list daily goal completions")
	}
	return list, nil
}
