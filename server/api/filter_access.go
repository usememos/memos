package api

import (
	"context"
	"slices"

	"github.com/pkg/errors"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	filterpkg "github.com/usememos/memos/filter"
	"github.com/usememos/memos/store"
)

func (s *APIService) validateMemoFilterForUser(ctx context.Context, filterText string, user *store.User) error {
	engine, err := filterpkg.DefaultEngine()
	if err != nil {
		return status.Errorf(codes.Internal, "failed to initialize filter: %v", err)
	}
	return s.validateFilterSpaceAccess(ctx, filterText, engine, user)
}

func (s *APIService) validateAttachmentFilterForUser(ctx context.Context, filterText string, user *store.User) error {
	engine, err := filterpkg.DefaultAttachmentEngine()
	if err != nil {
		return status.Errorf(codes.Internal, "failed to initialize filter: %v", err)
	}
	return s.validateFilterSpaceAccess(ctx, filterText, engine, user)
}

func (s *APIService) validateFilterSpaceAccess(ctx context.Context, filterText string, engine *filterpkg.Engine, user *store.User) error {
	program, err := engine.Compile(ctx, filterText)
	if err != nil {
		return status.Errorf(codes.InvalidArgument, "invalid filter: %v", err)
	}
	if _, err := program.Render(filterpkg.RenderOptions{Dialect: s.filterDialect()}); err != nil {
		return status.Errorf(codes.InvalidArgument, "invalid filter: %v", err)
	}

	spaceNames := map[string]struct{}{}
	if err := collectSpaceFilterNames(program.ConditionTree(), spaceNames); err != nil {
		return status.Errorf(codes.InvalidArgument, "invalid filter: %v", err)
	}
	if len(spaceNames) == 0 {
		return nil
	}
	if user == nil {
		return status.Error(codes.Unauthenticated, "user not authenticated")
	}

	names := make([]string, 0, len(spaceNames))
	for name := range spaceNames {
		names = append(names, name)
	}
	slices.Sort(names)
	for _, name := range names {
		if _, err := s.resolveWritableSpaceByName(ctx, name, user.ID); err != nil {
			return err
		}
	}
	return nil
}

// collectSpaceFilterNames adds every Space that condition names to names, so the
// caller's membership can be checked. A Space counts as named wherever it
// appears, including under a negation or in a comparison that excludes it.
func collectSpaceFilterNames(condition filterpkg.Condition, names map[string]struct{}) error {
	switch condition := condition.(type) {
	case *filterpkg.LogicalCondition:
		if err := collectSpaceFilterNames(condition.Left, names); err != nil {
			return err
		}
		return collectSpaceFilterNames(condition.Right, names)
	case *filterpkg.NotCondition:
		return collectSpaceFilterNames(condition.Expr, names)
	case *filterpkg.ComparisonCondition:
		if !valueReferencesSpace(condition.Left) && !valueReferencesSpace(condition.Right) {
			return nil
		}
		field, ok := condition.Left.(*filterpkg.FieldRef)
		if !ok || field.Name != "space" || (condition.Operator != filterpkg.CompareEq && condition.Operator != filterpkg.CompareNeq) {
			return errors.New("space only supports the ==, !=, and in operators")
		}
		if literal, ok := condition.Right.(*filterpkg.LiteralValue); ok && literal.Value == nil {
			return nil
		}
		name, ok := spaceNameLiteral(condition.Right)
		if !ok {
			return errors.New("space must be compared with a resource name or null")
		}
		names[name] = struct{}{}
	case *filterpkg.InCondition:
		if slices.ContainsFunc(condition.Values, valueReferencesSpace) {
			return errors.New("space must be on the left side of the in operator")
		}
		if !valueReferencesSpace(condition.Left) {
			return nil
		}
		for _, value := range condition.Values {
			name, ok := spaceNameLiteral(value)
			if !ok {
				return errors.New("space in only accepts a list of resource names")
			}
			names[name] = struct{}{}
		}
	case *filterpkg.ElementInCondition:
		if condition.Field == "space" || valueReferencesSpace(condition.Element) {
			return errors.New("space must be on the left side of the in operator")
		}
	case *filterpkg.FieldPredicateCondition:
		if condition.Field == "space" {
			return errors.New("space must be compared with a resource name or null")
		}
	case *filterpkg.TextMatchCondition:
		if condition.Field == "space" {
			return errors.New("space does not support text matching")
		}
	case *filterpkg.RegexCondition:
		if condition.Field == "space" {
			return errors.New("space does not support regular expressions")
		}
	case *filterpkg.ListComprehensionCondition:
		if condition.Field == "space" {
			return errors.New("space does not support list operations")
		}
	default:
		// Other condition types cannot reference a space.
	}
	return nil
}

// spaceNameLiteral returns the string that value holds as a literal.
func spaceNameLiteral(value filterpkg.ValueExpr) (string, bool) {
	literal, ok := value.(*filterpkg.LiteralValue)
	if !ok {
		return "", false
	}
	name, ok := literal.Value.(string)
	return name, ok
}

func valueReferencesSpace(value filterpkg.ValueExpr) bool {
	switch value := value.(type) {
	case *filterpkg.FieldRef:
		return value.Name == "space"
	case *filterpkg.FunctionValue:
		if slices.ContainsFunc(value.Args, valueReferencesSpace) {
			return true
		}
	case *filterpkg.FieldAccessorValue:
		return value.Field == "space"
	default:
		// Other value expressions cannot reference a space.
	}
	return false
}
