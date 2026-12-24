package filter

import (
	"context"
	"math"
	"testing"

	"github.com/stretchr/testify/require"
	exprv1 "google.golang.org/genproto/googleapis/api/expr/v1alpha1"
)

func TestCompareLiteralsPreservesInt64PrecisionAndNullEquality(t *testing.T) {
	t.Parallel()

	engine, err := NewEngine(NewSchema())
	require.NoError(t, err)

	tests := []struct {
		expr string
		want bool
	}{
		{expr: `9007199254740992 == 9007199254740993`, want: false},
		{expr: `9007199254740992 != 9007199254740993`, want: true},
		{expr: `9007199254740993 > 9007199254740992`, want: true},
		{expr: `9007199254740992 < 9007199254740993`, want: true},
		{expr: `9223372036854775807 == 9223372036854775806`, want: false},
		{expr: `null == null`, want: true},
		{expr: `null != null`, want: false},
	}

	for _, tc := range tests {
		t.Run(tc.expr, func(t *testing.T) {
			program, err := engine.Compile(context.Background(), tc.expr)
			require.NoError(t, err)
			cond, ok := program.condition.(*ConstantCondition)
			require.True(t, ok, "expected constant condition for %s", tc.expr)
			require.Equal(t, tc.want, cond.Value)
		})
	}
}

func TestCompareLiteralsIntFloatBoundaries(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name  string
		left  any
		op    ComparisonOperator
		right any
		want  bool
	}{
		{name: "int64 above 2^53 unequal to float64", left: int64(9007199254740993), op: CompareEq, right: float64(9007199254740992), want: false},
		{name: "int64 above 2^53 greater than float64", left: int64(9007199254740993), op: CompareGt, right: float64(9007199254740992), want: true},
		{name: "float64 less than int64 above 2^53", left: float64(9007199254740992), op: CompareLt, right: int64(9007199254740993), want: true},
		{name: "max int64 less than 2^63 float", left: int64(math.MaxInt64), op: CompareLt, right: float64(1 << 63), want: true},
		{name: "min int64 equals -2^63 float", left: int64(math.MinInt64), op: CompareEq, right: -float64(1 << 63), want: true},
		{name: "negative fractional comparison", left: int64(-1), op: CompareGt, right: float64(-1.5), want: true},
		{name: "positive fractional comparison", left: int64(1), op: CompareLt, right: float64(1.5), want: true},
		{name: "NaN not equal", left: int64(1), op: CompareNeq, right: math.NaN(), want: true},
		{name: "NaN not less", left: int64(1), op: CompareLt, right: math.NaN(), want: false},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := compareLiterals(tc.left, tc.op, tc.right)
			require.NoError(t, err)
			require.Equal(t, tc.want, got)
		})
	}
}

func TestGetConstValueRejectsOverflowingUint64(t *testing.T) {
	t.Parallel()

	maxSafe := &exprv1.Expr{
		ExprKind: &exprv1.Expr_ConstExpr{
			ConstExpr: &exprv1.Constant{
				ConstantKind: &exprv1.Constant_Uint64Value{Uint64Value: math.MaxInt64},
			},
		},
	}
	val, err := getConstValue(maxSafe)
	require.NoError(t, err)
	require.Equal(t, int64(math.MaxInt64), val)

	overflow := &exprv1.Expr{
		ExprKind: &exprv1.Expr_ConstExpr{
			ConstExpr: &exprv1.Constant{
				ConstantKind: &exprv1.Constant_Uint64Value{Uint64Value: math.MaxInt64 + 1},
			},
		},
	}
	_, err = getConstValue(overflow)
	require.ErrorContains(t, err, "overflows int64")
}

func TestCompileRejectsIntegerArithmeticOverflow(t *testing.T) {
	t.Parallel()

	engine, err := NewEngine(NewSchema())
	require.NoError(t, err)

	overflowExprs := []string{
		`size(tags) > 9223372036854775807 + 1`,
		`size(tags) > -9223372036854775808 - 1`,
		`size(tags) > 9223372036854775807 * 2`,
		`size(tags) > -9223372036854775808 / -1`,
		`size(tags) > -9223372036854775808 % -1`,
		`created_ts > timestamp(9223372036854775807) + duration("1s")`,
		`18446744073709551615u == 18446744073709551615u`,
	}

	for _, expr := range overflowExprs {
		t.Run(expr, func(t *testing.T) {
			_, err := engine.Compile(context.Background(), expr)
			require.ErrorContains(t, err, "overflow")
		})
	}
}
