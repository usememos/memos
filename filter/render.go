package filter

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/pkg/errors"
	"golang.org/x/text/unicode/norm"
)

type renderer struct {
	schema             Schema
	dialect            DialectName
	placeholderOffset  int
	placeholderCounter int
	args               []any
}

type renderResult struct {
	sql string
}

func newRenderer(schema Schema, opts RenderOptions) *renderer {
	return &renderer{
		schema:            schema,
		dialect:           opts.Dialect,
		placeholderOffset: opts.PlaceholderOffset,
	}
}

func (r *renderer) Render(cond Condition) (Statement, error) {
	// Fold boolean constants first: a subtree that folds away must never reach
	// the renderer, or its arguments would outlive its discarded SQL and shift
	// every later positional bind.
	cond = foldConstants(cond)
	if c, ok := cond.(*ConstantCondition); ok {
		if c.Value {
			return Statement{SQL: "", Args: []any{}}, nil
		}
		return Statement{SQL: "1 = 0", Args: []any{}}, nil
	}

	result, err := r.renderCondition(cond)
	if err != nil {
		return Statement{}, err
	}
	args := r.args
	if args == nil {
		args = []any{}
	}
	if err := checkPlaceholderParity(result.sql, args, r.dialect, r.placeholderOffset); err != nil {
		return Statement{}, err
	}
	return Statement{SQL: result.sql, Args: args}, nil
}

// foldConstants removes boolean constants from the condition tree, so every
// subtree the renderer visits contributes its SQL and its arguments together.
// The result is either a single ConstantCondition or a tree with no constants.
func foldConstants(cond Condition) Condition {
	switch c := cond.(type) {
	case *LogicalCondition:
		left := foldConstants(c.Left)
		right := foldConstants(c.Right)
		leftConst, leftOK := left.(*ConstantCondition)
		rightConst, rightOK := right.(*ConstantCondition)
		// AND is decided by a false operand, OR by a true one; the other
		// constant is the operator's identity and drops out.
		decisive := c.Operator == LogicalOr
		if (leftOK && leftConst.Value == decisive) || (rightOK && rightConst.Value == decisive) {
			return &ConstantCondition{Value: decisive}
		}
		if leftOK {
			return right
		}
		if rightOK {
			return left
		}
		return &LogicalCondition{Operator: c.Operator, Left: left, Right: right}
	case *NotCondition:
		child := foldConstants(c.Expr)
		if childConst, ok := child.(*ConstantCondition); ok {
			return &ConstantCondition{Value: !childConst.Value}
		}
		return &NotCondition{Expr: child}
	default:
		return cond
	}
}

var postgresPlaceholderPattern = regexp.MustCompile(`\$(\d+)`)

// checkPlaceholderParity rejects a fragment whose placeholders and arguments
// disagree. Callers bind positionally after appending their own predicates, so
// a surplus argument would silently bind to a later placeholder.
func checkPlaceholderParity(sql string, args []any, dialect DialectName, offset int) error {
	if dialect != DialectPostgres {
		if count := strings.Count(sql, "?"); count != len(args) {
			return errors.Errorf("filter rendered %d placeholders for %d arguments", count, len(args))
		}
		return nil
	}
	matches := postgresPlaceholderPattern.FindAllStringSubmatch(sql, -1)
	if len(matches) != len(args) {
		return errors.Errorf("filter rendered %d placeholders for %d arguments", len(matches), len(args))
	}
	seen := make(map[int]bool, len(matches))
	for _, match := range matches {
		n, err := strconv.Atoi(match[1])
		if err != nil || n <= offset || n > offset+len(args) || seen[n] {
			return errors.Errorf("filter rendered out-of-range placeholder $%s", match[1])
		}
		seen[n] = true
	}
	return nil
}

func (r *renderer) renderCondition(cond Condition) (renderResult, error) {
	switch c := cond.(type) {
	case *LogicalCondition:
		return r.renderLogicalCondition(c)
	case *NotCondition:
		return r.renderNotCondition(c)
	case *FieldPredicateCondition:
		return r.renderFieldPredicate(c)
	case *ComparisonCondition:
		return r.renderComparison(c)
	case *InCondition:
		return r.renderInCondition(c)
	case *ElementInCondition:
		return r.renderElementInCondition(c)
	case *TextMatchCondition:
		return r.renderTextMatch(c)
	case *RegexCondition:
		return r.renderRegex(c)
	case *ListComprehensionCondition:
		return r.renderListComprehension(c)
	case *ConstantCondition:
		return renderResult{}, errors.New("constant condition must be folded before rendering")
	default:
		return renderResult{}, errors.Errorf("unsupported condition type %T", c)
	}
}

func (r *renderer) renderLogicalCondition(cond *LogicalCondition) (renderResult, error) {
	left, err := r.renderCondition(cond.Left)
	if err != nil {
		return renderResult{}, err
	}
	right, err := r.renderCondition(cond.Right)
	if err != nil {
		return renderResult{}, err
	}

	switch cond.Operator {
	case LogicalAnd, LogicalOr:
		return renderResult{sql: fmt.Sprintf("(%s %s %s)", left.sql, cond.Operator, right.sql)}, nil
	default:
		return renderResult{}, errors.Errorf("unsupported logical operator %s", cond.Operator)
	}
}

func (r *renderer) renderNotCondition(cond *NotCondition) (renderResult, error) {
	child, err := r.renderCondition(cond.Expr)
	if err != nil {
		return renderResult{}, err
	}

	return renderResult{
		sql: fmt.Sprintf("NOT (%s)", child.sql),
	}, nil
}

func (r *renderer) renderFieldPredicate(cond *FieldPredicateCondition) (renderResult, error) {
	field, ok := r.schema.Field(cond.Field)
	if !ok {
		return renderResult{}, errors.Errorf("unknown field %q", cond.Field)
	}

	switch field.Kind {
	case FieldKindBoolColumn:
		column := qualifyColumn(r.dialect, field.Column)
		return renderResult{
			sql: fmt.Sprintf("%s IS TRUE", column),
		}, nil
	case FieldKindJSONBool:
		sql, err := r.jsonBoolPredicate(field)
		if err != nil {
			return renderResult{}, err
		}
		return renderResult{sql: sql}, nil
	case FieldKindJSONExists:
		sql, err := r.jsonExistsSQL(field)
		if err != nil {
			return renderResult{}, errors.Wrap(err, "failed to render JSON existence predicate")
		}
		return renderResult{sql: sql}, nil
	case FieldKindExists:
		sql, err := r.existsPredicate(field)
		if err != nil {
			return renderResult{}, errors.Wrap(err, "failed to render existence predicate")
		}
		return renderResult{sql: sql}, nil
	default:
		return renderResult{}, errors.Errorf("field %q cannot be used as a predicate", cond.Field)
	}
}

func (r *renderer) renderComparison(cond *ComparisonCondition) (renderResult, error) {
	switch left := cond.Left.(type) {
	case *FieldRef:
		field, ok := r.schema.Field(left.Name)
		if !ok {
			return renderResult{}, errors.Errorf("unknown field %q", left.Name)
		}
		switch field.Kind {
		case FieldKindBoolColumn:
			return r.renderBoolColumnComparison(field, cond.Operator, cond.Right)
		case FieldKindJSONBool:
			return r.renderJSONBoolComparison(field, cond.Operator, cond.Right)
		case FieldKindJSONExists:
			return r.renderJSONExistsComparison(field, cond.Operator, cond.Right)
		case FieldKindExists:
			return r.renderExistsComparison(field, cond.Operator, cond.Right)
		case FieldKindScalar:
			return r.renderScalarComparison(field, cond.Operator, cond.Right)
		default:
			return renderResult{}, errors.Errorf("field %q does not support comparison", field.Name)
		}
	case *FunctionValue:
		return r.renderFunctionComparison(left, cond.Operator, cond.Right)
	case *FieldAccessorValue:
		return r.renderAccessorComparison(left, cond.Operator, cond.Right)
	default:
		return renderResult{}, errors.New("comparison must start with a field reference or supported function")
	}
}

// accessorSpec maps a CEL timestamp accessor to per-dialect SQL date-part tokens
// and the offset to subtract so the result matches CEL's base (e.g. CEL months
// are 0-based but every dialect reports 1-based, so off=1). off is indexed
// [sqlite, postgres, mysql].
type accessorSpec struct {
	sqlite string // strftime format specifier
	pg     string // EXTRACT field
	mysql  string // function name
	off    [3]int
}

var accessorSpecs = map[string]accessorSpec{
	"getFullYear":   {"%Y", "YEAR", "YEAR", [3]int{0, 0, 0}},
	"getMonth":      {"%m", "MONTH", "MONTH", [3]int{1, 1, 1}},
	"getDate":       {"%d", "DAY", "DAYOFMONTH", [3]int{0, 0, 0}},
	"getDayOfMonth": {"%d", "DAY", "DAYOFMONTH", [3]int{1, 1, 1}},
	"getDayOfWeek":  {"%w", "DOW", "DAYOFWEEK", [3]int{0, 0, 1}},
	"getDayOfYear":  {"%j", "DOY", "DAYOFYEAR", [3]int{1, 1, 1}},
	"getHours":      {"%H", "HOUR", "HOUR", [3]int{0, 0, 0}},
	"getMinutes":    {"%M", "MINUTE", "MINUTE", [3]int{0, 0, 0}},
	"getSeconds":    {"%S", "SECOND", "SECOND", [3]int{0, 0, 0}},
}

func (r *renderer) renderAccessorComparison(acc *FieldAccessorValue, op ComparisonOperator, right ValueExpr) (renderResult, error) {
	field, ok := r.schema.Field(acc.Field)
	if !ok {
		return renderResult{}, errors.Errorf("unknown field %q", acc.Field)
	}
	value, err := expectNumericLiteral(right)
	if err != nil {
		return renderResult{}, err
	}
	expr, err := r.timestampAccessorExpr(field, acc.Accessor)
	if err != nil {
		return renderResult{}, err
	}
	placeholder := r.addArg(value)
	return renderResult{
		sql: fmt.Sprintf("%s %s %s", expr, sqlOperator(op), placeholder),
	}, nil
}

// timestampAccessorExpr builds a dialect-specific integer expression for a CEL
// timestamp accessor. Extraction is UTC on SQLite/Postgres (epoch columns); on
// MySQL the TIMESTAMP column is read in the server session time zone.
func (r *renderer) timestampAccessorExpr(field Field, accessor string) (string, error) {
	spec, ok := accessorSpecs[accessor]
	if !ok {
		return "", errors.Errorf("unsupported timestamp accessor %q", accessor)
	}
	col := qualifyColumn(r.dialect, field.Column)
	var base string
	var off int
	switch r.dialect {
	case DialectSQLite:
		base = fmt.Sprintf("CAST(strftime('%s', %s, 'unixepoch') AS INTEGER)", spec.sqlite, col)
		off = spec.off[0]
	case DialectPostgres:
		base = fmt.Sprintf("CAST(EXTRACT(%s FROM to_timestamp(%s) AT TIME ZONE 'UTC') AS INTEGER)", spec.pg, col)
		off = spec.off[1]
	case DialectMySQL:
		base = fmt.Sprintf("%s(%s)", spec.mysql, col)
		off = spec.off[2]
	default:
		return "", errors.Errorf("unsupported dialect %q", r.dialect)
	}
	if off != 0 {
		base = fmt.Sprintf("(%s - %d)", base, off)
	}
	return base, nil
}

func (r *renderer) renderFunctionComparison(fn *FunctionValue, op ComparisonOperator, right ValueExpr) (renderResult, error) {
	if fn.Name != "size" {
		return renderResult{}, errors.Errorf("unsupported function %s in comparison", fn.Name)
	}
	if len(fn.Args) != 1 {
		return renderResult{}, errors.New("size() expects one argument")
	}
	fieldArg, ok := fn.Args[0].(*FieldRef)
	if !ok {
		return renderResult{}, errors.New("size() argument must be a field")
	}

	field, ok := r.schema.Field(fieldArg.Name)
	if !ok {
		return renderResult{}, errors.Errorf("unknown field %q", fieldArg.Name)
	}
	if field.Kind == FieldKindVirtualAlias {
		field, ok = r.schema.ResolveAlias(fieldArg.Name)
		if !ok {
			return renderResult{}, errors.Errorf("invalid alias %q", fieldArg.Name)
		}
	}

	value, err := expectNumericLiteral(right)
	if err != nil {
		return renderResult{}, err
	}

	var expr string
	switch {
	case field.Kind == FieldKindJSONList:
		expr = jsonArrayLengthExpr(r.dialect, field)
	case field.Kind == FieldKindScalar && field.Type == FieldTypeString:
		expr = stringLengthExpr(r.dialect, field.columnExpr(r.dialect))
	default:
		return renderResult{}, errors.Errorf("size() does not support field %q", field.Name)
	}

	placeholder := r.addArg(value)
	return renderResult{
		sql: fmt.Sprintf("%s %s %s", expr, sqlOperator(op), placeholder),
	}, nil
}

// stringLengthExpr returns the character-count expression for a string column.
// MySQL's LENGTH counts bytes, so CHAR_LENGTH is used to count characters and
// match CEL's size() code-point semantics; SQLite/Postgres LENGTH already counts
// characters.
func stringLengthExpr(d DialectName, colExpr string) string {
	if d == DialectMySQL {
		return fmt.Sprintf("CHAR_LENGTH(%s)", colExpr)
	}
	return fmt.Sprintf("LENGTH(%s)", colExpr)
}

func (r *renderer) renderScalarComparison(field Field, op ComparisonOperator, right ValueExpr) (renderResult, error) {
	lit, err := expectLiteral(right)
	if err != nil {
		return renderResult{}, err
	}

	columnExpr := field.columnExpr(r.dialect)
	if lit == nil {
		switch op {
		case CompareEq:
			return renderResult{sql: fmt.Sprintf("%s IS NULL", columnExpr)}, nil
		case CompareNeq:
			return renderResult{sql: fmt.Sprintf("%s IS NOT NULL", columnExpr)}, nil
		default:
			return renderResult{}, errors.Errorf("operator %s not supported for null comparison", op)
		}
	}

	placeholder := ""
	switch field.Type {
	case FieldTypeString:
		value, ok := lit.(string)
		if !ok {
			return renderResult{}, errors.Errorf("field %q expects string value", field.Name)
		}
		placeholder = r.addArg(value)
	case FieldTypeInt, FieldTypeTimestamp:
		num, err := toInt64(lit)
		if err != nil {
			return renderResult{}, errors.Wrapf(err, "field %q expects integer value", field.Name)
		}
		placeholder = r.addArg(num)
	default:
		return renderResult{}, errors.Errorf("unsupported data type %q for field %s", field.Type, field.Name)
	}

	predicate := fmt.Sprintf("%s %s %s", columnExpr, sqlOperator(op), placeholder)
	if op == CompareNeq {
		return renderResult{
			sql: nullSafeDefault(field, predicate, "TRUE"),
		}, nil
	}
	return renderResult{
		sql: nullSafe(field, predicate),
	}, nil
}

// nullSafe turns a comparison on a Nullable field into FALSE where the field
// is NULL, as CEL evaluates `null == "x"` to false. Left as SQL NULL, the
// comparison would stay NULL under NOT and drop those rows from `!(...)`.
func nullSafe(field Field, predicate string) string {
	return nullSafeDefault(field, predicate, "FALSE")
}

// nullSafeDefault wraps predicate in COALESCE(..., fallback) for Nullable fields.
// CEL evaluates `null != x` to true and `null == x` / `null in [...]` to false.
func nullSafeDefault(field Field, predicate, fallback string) string {
	if !field.Nullable {
		return predicate
	}
	return fmt.Sprintf("COALESCE(%s, %s)", predicate, fallback)
}

func (r *renderer) renderBoolColumnComparison(field Field, op ComparisonOperator, right ValueExpr) (renderResult, error) {
	value, err := expectBool(right)
	if err != nil {
		return renderResult{}, err
	}
	placeholder := r.addBoolArg(value)
	column := qualifyColumn(r.dialect, field.Column)
	return renderResult{
		sql: fmt.Sprintf("%s %s %s", column, sqlOperator(op), placeholder),
	}, nil
}

// renderJSONBoolComparison compares a JSON boolean flag with a literal. Memo
// payloads omit false flags, so a missing key means false: comparisons reuse
// jsonBoolPredicate, which already treats a missing key or a NULL payload as
// false on every dialect.
func (r *renderer) renderJSONBoolComparison(field Field, op ComparisonOperator, right ValueExpr) (renderResult, error) {
	value, err := expectBool(right)
	if err != nil {
		return renderResult{}, errors.Wrap(err, "json boolean comparison requires a boolean value")
	}
	predicate, err := r.jsonBoolPredicate(field)
	if err != nil {
		return renderResult{}, errors.Wrap(err, "failed to render JSON boolean comparison")
	}
	return renderPredicateComparison(field, op, value, predicate)
}

func (r *renderer) renderInCondition(cond *InCondition) (renderResult, error) {
	fieldRef, ok := cond.Left.(*FieldRef)
	if !ok {
		return renderResult{}, errors.New("IN operator requires a field on the left-hand side")
	}

	if fieldRef.Name == "tag" {
		return r.renderTagInList(cond.Values)
	}

	field, ok := r.schema.Field(fieldRef.Name)
	if !ok {
		return renderResult{}, errors.Errorf("unknown field %q", fieldRef.Name)
	}

	if field.Kind != FieldKindScalar {
		return renderResult{}, errors.Errorf("field %q does not support IN()", fieldRef.Name)
	}

	return r.renderScalarInCondition(field, cond.Values)
}

func (r *renderer) renderTagInList(values []ValueExpr) (renderResult, error) {
	field, ok := r.schema.ResolveAlias("tag")
	if !ok {
		return renderResult{}, errors.New("tag attribute is not configured")
	}

	conditions := make([]string, 0, len(values))
	for _, v := range values {
		lit, err := expectLiteral(v)
		if err != nil {
			return renderResult{}, err
		}
		str, ok := lit.(string)
		if !ok {
			return renderResult{}, errors.New("tags must be compared with string literals")
		}

		condition, err := r.renderJSONListContains(field, str)
		if err != nil {
			return renderResult{}, err
		}
		conditions = append(conditions, condition.sql)
	}

	if len(conditions) == 0 {
		return renderResult{sql: "1 = 0"}, nil
	}
	if len(conditions) == 1 {
		return renderResult{sql: conditions[0]}, nil
	}
	return renderResult{
		sql: fmt.Sprintf("(%s)", strings.Join(conditions, " OR ")),
	}, nil
}

func (r *renderer) renderElementInCondition(cond *ElementInCondition) (renderResult, error) {
	field, ok := r.schema.Field(cond.Field)
	if !ok {
		return renderResult{}, errors.Errorf("unknown field %q", cond.Field)
	}
	if field.Kind != FieldKindJSONList {
		return renderResult{}, errors.Errorf("field %q is not a tag list", cond.Field)
	}

	lit, err := expectLiteral(cond.Element)
	if err != nil {
		return renderResult{}, err
	}
	str, ok := lit.(string)
	if !ok {
		return renderResult{}, errors.New("tags membership requires string literal")
	}

	return r.renderJSONListContains(field, str)
}

func (r *renderer) renderJSONListContains(field Field, value string) (renderResult, error) {
	// Tags are stored NFC-normalized; match the query term the same way.
	return r.renderTagComprehension(field, &EqualsPredicate{Value: norm.NFC.String(value)}, ComprehensionExists)
}

func (r *renderer) renderScalarInCondition(field Field, values []ValueExpr) (renderResult, error) {
	if field.Type != FieldTypeString && field.Type != FieldTypeInt {
		return renderResult{}, errors.Errorf("field %q does not support IN() comparisons", field.Name)
	}
	if len(values) == 0 {
		return renderResult{sql: "1 = 0"}, nil
	}

	placeholders := make([]string, 0, len(values))

	for _, v := range values {
		lit, err := expectLiteral(v)
		if err != nil {
			return renderResult{}, err
		}
		switch field.Type {
		case FieldTypeString:
			str, ok := lit.(string)
			if !ok {
				return renderResult{}, errors.Errorf("field %q expects string values", field.Name)
			}
			placeholders = append(placeholders, r.addArg(str))
		case FieldTypeInt:
			num, err := toInt64(lit)
			if err != nil {
				return renderResult{}, err
			}
			placeholders = append(placeholders, r.addArg(num))
		default:
			return renderResult{}, errors.Errorf("field %q does not support IN() comparisons", field.Name)
		}
	}

	column := field.columnExpr(r.dialect)
	return renderResult{
		sql: nullSafe(field, fmt.Sprintf("%s IN (%s)", column, strings.Join(placeholders, ","))),
	}, nil
}

func (r *renderer) renderTextMatch(cond *TextMatchCondition) (renderResult, error) {
	field, ok := r.schema.Field(cond.Field)
	if !ok {
		return renderResult{}, errors.Errorf("unknown field %q", cond.Field)
	}
	column := field.columnExpr(r.dialect)
	// Normalize the search term to NFC; the column side is normalized
	// when folding, so composed and decomposed spellings match.
	value := norm.NFC.String(cond.Value)
	if cond.Mode == TextMatchSuffix {
		// The editor saves content with a trailing newline, so a suffix match
		// ignores trailing newlines on both sides.
		column = r.trimTrailingNewlines(column)
		value = strings.TrimRight(value, "\r\n")
	}
	pattern := likePattern(cond.Mode, value)
	// Memo content is stored as the editor's serialized Markdown, which
	// backslash-escapes literal punctuation ("[x]" is stored "\[x\]"), so a
	// contains term read off the rendered text can be broken up by those
	// backslashes in the column. A term that can be affected (any ASCII
	// punctuation) is matched with the backslashes removed from both the
	// content and the term. Whatever matches the raw content also matches
	// this way, so the comparison only adds matches. A term that strips to
	// empty (only backslashes) would match everything and keeps the raw
	// comparison. Only contains widens: prefix/suffix keep raw-content
	// semantics.
	if cond.Mode == TextMatchContains && field.MatchesMarkdownEscapedText && hasASCIIPunctuation(cond.Value) {
		if stripped := norm.NFC.String(strings.ReplaceAll(value, `\`, ``)); stripped != "" {
			column = stripBackslashesExpr(r.dialect, column)
			pattern = likePattern(cond.Mode, stripped)
		}
	}
	return renderResult{sql: r.foldedLike(column, pattern)}, nil
}

// trimTrailingNewlines renders colExpr with its trailing newline characters removed.
func (r *renderer) trimTrailingNewlines(colExpr string) string {
	switch r.dialect {
	case DialectSQLite:
		return fmt.Sprintf("RTRIM(%s, char(13, 10))", colExpr)
	case DialectPostgres:
		return fmt.Sprintf("RTRIM(%s, chr(13) || chr(10))", colExpr)
	default:
		// MySQL and MariaDB TRIM removes repeats of one string only, so the
		// kept length is measured on a copy whose CRs are LFs and the column
		// itself is cut to that length. The length is the same in both because
		// the swap is one character for one. A regular expression is avoided:
		// its step limit fails the whole query on a memo with very many lines.
		// CHAR(n USING utf8mb4) does not depend on NO_BACKSLASH_ESCAPES and keeps
		// the copy a character string, so the length counts characters. LEFT
		// keeps the column's collation, so LIKE still folds case.
		const cr, lf = "CHAR(13 USING utf8mb4)", "CHAR(10 USING utf8mb4)"
		return fmt.Sprintf("LEFT(%[1]s, CHAR_LENGTH(TRIM(TRAILING %[3]s FROM REPLACE(%[1]s, %[2]s, %[3]s))))", colExpr, cr, lf)
	}
}

func (r *renderer) renderRegex(cond *RegexCondition) (renderResult, error) {
	field, ok := r.schema.Field(cond.Field)
	if !ok {
		return renderResult{}, errors.Errorf("unknown field %q", cond.Field)
	}
	column := field.columnExpr(r.dialect)
	switch r.dialect {
	case DialectPostgres:
		// POSIX regex match operator.
		return renderResult{sql: fmt.Sprintf("%s ~ %s", column, r.addArg(cond.Pattern))}, nil
	case DialectMySQL, DialectSQLite:
		// MySQL has a native REGEXP operator; SQLite uses the registered regexp() function.
		return renderResult{sql: fmt.Sprintf("%s REGEXP %s", column, r.addArg(cond.Pattern))}, nil
	default:
		return renderResult{}, errors.Errorf("unsupported dialect %s", r.dialect)
	}
}

// foldedLike renders a case-insensitive LIKE comparison of colExpr against a
// (already metacharacter-escaped) pattern, using each dialect's case-folding.
func (r *renderer) foldedLike(colExpr, pattern string) string {
	switch r.dialect {
	case DialectSQLite:
		// memos_unicode_lower gives Unicode-aware folding; ESCAPE '\' is required
		// because SQLite has no default LIKE escape character.
		return fmt.Sprintf(`memos_unicode_lower(%s) LIKE memos_unicode_lower(%s) ESCAPE '\'`, colExpr, r.addArg(pattern))
	case DialectPostgres:
		// ILIKE is case-insensitive; backslash is the default escape character.
		// normalize() makes legacy decomposed content match the
		// NFC-normalized pattern.
		return fmt.Sprintf("normalize(%s, NFC) ILIKE %s", colExpr, r.addArg(pattern))
	default:
		// MySQL disables the default LIKE escape under NO_BACKSLASH_ESCAPES.
		// X'5C' names the backslash used by escapeLikeLiteral in either mode.
		return fmt.Sprintf("%s LIKE %s ESCAPE X'5C'", colExpr, r.addArg(pattern))
	}
}

// likePattern escapes LIKE metacharacters in value and wraps it for the mode.
func likePattern(mode TextMatchMode, value string) string {
	escaped := escapeLikeLiteral(value)
	switch mode {
	case TextMatchPrefix:
		return escaped + "%"
	case TextMatchSuffix:
		return "%" + escaped
	default:
		return "%" + escaped + "%"
	}
}

// escapeLikeLiteral escapes the LIKE metacharacters \, %, and _ so user input
// is matched literally. Backslash is the escape character on all three dialects.
func escapeLikeLiteral(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

// stripBackslashesExpr removes backslashes from a text column expression so a
// contains term also matches Markdown-escaped content (stored "\[x\]" for the
// rendered "[x]"). A code-point function produces the backslash literal on all
// three dialects — Postgres calls it CHR, SQLite and MySQL call it CHAR —
// avoiding quoted-literal escapes like '\\' whose meaning varies by dialect.
func stripBackslashesExpr(d DialectName, colExpr string) string {
	if d == DialectPostgres {
		return fmt.Sprintf("REPLACE(%s, CHR(92), '')", colExpr)
	}
	return fmt.Sprintf("REPLACE(%s, CHAR(92), '')", colExpr)
}

// hasASCIIPunctuation reports whether s contains a character the Markdown
// serializer may backslash-escape, i.e. whether the escaped and unescaped
// stored spellings of the term can differ.
func hasASCIIPunctuation(s string) bool {
	for i := 0; i < len(s); i++ {
		if isASCIIPunctuation(s[i]) {
			return true
		}
	}
	return false
}

func isASCIIPunctuation(c byte) bool {
	switch {
	case c >= '!' && c <= '/',
		c >= ':' && c <= '@',
		c >= '[' && c <= '`',
		c >= '{' && c <= '~':
		return true
	}
	return false
}

func (r *renderer) renderListComprehension(cond *ListComprehensionCondition) (renderResult, error) {
	field, ok := r.schema.Field(cond.Field)
	if !ok {
		return renderResult{}, errors.Errorf("unknown field %q", cond.Field)
	}

	if field.Kind != FieldKindJSONList {
		return renderResult{}, errors.Errorf("field %q is not a JSON list", cond.Field)
	}

	return r.renderTagComprehension(field, cond.Predicate, cond.Kind)
}

// renderTagComprehension evaluates every tag predicate against individual JSON
// string elements. This avoids JSON text matching and gives all comprehension
// kinds the same exact, case-sensitive semantics.
func (r *renderer) renderTagComprehension(field Field, pred PredicateExpr, kind ComprehensionKind) (renderResult, error) {
	arrayExpr := jsonArrayExpr(r.dialect, field)
	elemCond, err := r.tagElementPredicateSQL("tag_item.value", pred)
	if err != nil {
		return renderResult{}, err
	}

	var elements, length string
	switch r.dialect {
	case DialectSQLite:
		arrayExpr = fmt.Sprintf("COALESCE(%s, JSON_ARRAY())", arrayExpr)
		elements = fmt.Sprintf("json_each(%s) AS tag_item", arrayExpr)
		length = fmt.Sprintf("json_array_length(%s)", arrayExpr)
	case DialectMySQL:
		arrayExpr = fmt.Sprintf("COALESCE(%s, JSON_ARRAY())", arrayExpr)
		elements = fmt.Sprintf("JSON_TABLE(%s, '$[*]' COLUMNS (value LONGTEXT PATH '$')) AS tag_item", arrayExpr)
		length = fmt.Sprintf("JSON_LENGTH(%s)", arrayExpr)
	case DialectPostgres:
		arrayExpr = fmt.Sprintf("COALESCE(%s, '[]'::jsonb)", arrayExpr)
		elements = fmt.Sprintf("jsonb_array_elements_text(%s) AS tag_item(value)", arrayExpr)
		length = fmt.Sprintf("jsonb_array_length(%s)", arrayExpr)
	default:
		return renderResult{}, errors.Errorf("unsupported dialect %s", r.dialect)
	}

	// MySQL rewrites `EXISTS (SELECT ... FROM JSON_TABLE(<outer column>))` into a semi-join
	// that drops the lateral dependency on the outer row, so the subquery silently evaluates
	// as empty and the predicate is always false. Counting rows keeps the correlation intact.
	// See TestTagComprehensionAvoidsMySQLExistsSemiJoin.
	anyMatch := func(cond string) string {
		if r.dialect == DialectMySQL {
			return fmt.Sprintf("(SELECT COUNT(*) FROM %s WHERE %s) > 0", elements, cond)
		}
		return fmt.Sprintf("EXISTS (SELECT 1 FROM %s WHERE %s)", elements, cond)
	}
	noMatch := func(cond string) string {
		if r.dialect == DialectMySQL {
			return fmt.Sprintf("(SELECT COUNT(*) FROM %s WHERE %s) = 0", elements, cond)
		}
		return fmt.Sprintf("NOT EXISTS (SELECT 1 FROM %s WHERE %s)", elements, cond)
	}

	switch kind {
	case ComprehensionExists:
		return renderResult{sql: anyMatch(elemCond)}, nil
	case ComprehensionAll:
		return renderResult{sql: fmt.Sprintf("(%s > 0 AND %s)", length, noMatch(fmt.Sprintf("NOT (%s)", elemCond)))}, nil
	case ComprehensionExistsOne:
		return renderResult{sql: fmt.Sprintf("(SELECT COUNT(*) FROM %s WHERE %s) = 1", elements, elemCond)}, nil
	default:
		return renderResult{}, errors.Errorf("unsupported comprehension kind %s", kind)
	}
}

// tagElementPredicateSQL renders an exact, case-sensitive predicate for one tag.
// SQLite's LIKE is case-insensitive for ASCII, so it uses string functions;
// MySQL and Postgres use binary/C-collated LIKE with an explicit escape byte.
func (r *renderer) tagElementPredicateSQL(element string, pred PredicateExpr) (string, error) {
	switch p := pred.(type) {
	case *EqualsPredicate:
		// Match both spellings: rebuilt payloads hold NFC tags, but a
		// payload awaiting (or failed) backfill still holds the legacy
		// decomposed tag.
		parts := make([]string, 0, 2)
		for _, value := range normalizedVariants(p.Value) {
			placeholder := r.addArg(value)
			switch r.dialect {
			case DialectSQLite:
				parts = append(parts, fmt.Sprintf("(%s COLLATE BINARY) = (%s COLLATE BINARY)", element, placeholder))
			case DialectMySQL:
				parts = append(parts, fmt.Sprintf("CAST(%s AS BINARY) = CAST(%s AS BINARY)", element, placeholder))
			case DialectPostgres:
				parts = append(parts, fmt.Sprintf("(%s COLLATE \"C\") = (%s::text COLLATE \"C\")", element, placeholder))
			default:
				return "", errors.Errorf("unsupported dialect %s", r.dialect)
			}
		}
		return "(" + strings.Join(parts, " OR ") + ")", nil
	case *StartsWithPredicate:
		return r.tagElementTextMatch(element, TextMatchPrefix, p.Prefix)
	case *EndsWithPredicate:
		return r.tagElementTextMatch(element, TextMatchSuffix, p.Suffix)
	case *ContainsPredicate:
		return r.tagElementTextMatch(element, TextMatchContains, p.Substring)
	default:
		return "", errors.Errorf("unsupported tag predicate %T", pred)
	}
	return "", errors.Errorf("unsupported dialect %s", r.dialect)
}

// normalizedVariants returns the NFC and NFD spellings of value, de-duplicated.
func normalizedVariants(value string) []string {
	nfc := norm.NFC.String(value)
	if nfd := norm.NFD.String(value); nfd != nfc {
		return []string{nfc, nfd}
	}
	return []string{nfc}
}

func (r *renderer) tagElementTextMatch(element string, mode TextMatchMode, value string) (string, error) {
	parts := make([]string, 0, 2)
	for _, variant := range normalizedVariants(value) {
		part, err := r.tagElementTextMatchVariant(element, mode, variant)
		if err != nil {
			return "", err
		}
		parts = append(parts, part)
	}
	return "(" + strings.Join(parts, " OR ") + ")", nil
}

func (r *renderer) tagElementTextMatchVariant(element string, mode TextMatchMode, value string) (string, error) {
	if value == "" {
		return "1 = 1", nil
	}

	switch r.dialect {
	case DialectSQLite:
		switch mode {
		case TextMatchPrefix:
			return fmt.Sprintf("instr(%s, %s) = 1", element, r.addArg(value)), nil
		case TextMatchSuffix:
			lengthValue := r.addArg(value)
			compareValue := r.addArg(value)
			return fmt.Sprintf("(substr(%s, -length(%s)) COLLATE BINARY) = (%s COLLATE BINARY)", element, lengthValue, compareValue), nil
		case TextMatchContains:
			return fmt.Sprintf("instr(%s, %s) > 0", element, r.addArg(value)), nil
		default:
			return "", errors.Errorf("unsupported tag text match mode %s", mode)
		}
	case DialectMySQL:
		pattern := tagLikePattern(mode, value)
		return fmt.Sprintf("CAST(%s AS BINARY) LIKE CAST(%s AS BINARY) ESCAPE '!'", element, r.addArg(pattern)), nil
	case DialectPostgres:
		pattern := tagLikePattern(mode, value)
		return fmt.Sprintf("(%s COLLATE \"C\") LIKE (%s::text COLLATE \"C\") ESCAPE '!'", element, r.addArg(pattern)), nil
	default:
		return "", errors.Errorf("unsupported dialect %s", r.dialect)
	}
}

func tagLikePattern(mode TextMatchMode, value string) string {
	escaped := strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(value)
	switch mode {
	case TextMatchPrefix:
		return escaped + "%"
	case TextMatchSuffix:
		return "%" + escaped
	default:
		return "%" + escaped + "%"
	}
}

// jsonExistsSQL renders a predicate that is true when the JSON key at the
// field's path holds a non-null value. A missing key and an explicit JSON null
// both count as absent on every dialect.
func (r *renderer) jsonExistsSQL(field Field) (string, error) {
	expr := jsonExtractExpr(r.dialect, field)
	switch r.dialect {
	case DialectSQLite, DialectPostgres:
		// SQLite's JSON_EXTRACT and Postgres' terminal ->> fold both a missing
		// key and a JSON null to SQL NULL.
		return fmt.Sprintf("%s IS NOT NULL", expr), nil
	case DialectMySQL:
		// MySQL's JSON_EXTRACT returns SQL NULL for a missing key but a JSON
		// null literal for an explicit null; JSON_TYPE reports 'NULL' only for
		// the latter, so both collapse to 'NULL' here.
		return fmt.Sprintf("COALESCE(JSON_TYPE(%s), 'NULL') != 'NULL'", expr), nil
	default:
		return "", errors.Errorf("unsupported dialect %s", r.dialect)
	}
}

func (r *renderer) renderJSONExistsComparison(field Field, op ComparisonOperator, right ValueExpr) (renderResult, error) {
	value, err := expectBool(right)
	if err != nil {
		return renderResult{}, errors.Wrap(err, "json existence comparison requires a boolean value")
	}
	existsSQL, err := r.jsonExistsSQL(field)
	if err != nil {
		return renderResult{}, errors.Wrap(err, "failed to render JSON existence comparison")
	}
	return renderPredicateComparison(field, op, value, existsSQL)
}

// existsPredicate renders a FieldKindExists field: an EXISTS subquery over the
// related rows, OR-ed with the field's JSON boolean flag when it has one. The
// flag goes through jsonBoolPredicate, so a missing key or NULL payload reads
// as false and the whole expression stays two-valued under NOT.
func (r *renderer) existsPredicate(field Field) (string, error) {
	related := field.Related
	if related == nil {
		return "", errors.Errorf("field %q has no related rows", field.Name)
	}
	where := fmt.Sprintf("%s = %s",
		qualifyColumn(r.dialect, Column{Table: related.Table, Name: related.ForeignKey}),
		qualifyColumn(r.dialect, related.Owner))
	if related.PrefixColumn != "" {
		if related.Prefix == "" || strings.ContainsAny(related.Prefix, `'"%_\`) {
			return "", errors.Errorf("field %q has an unsafe prefix %q", field.Name, related.Prefix)
		}
		where += fmt.Sprintf(" AND LOWER(%s) LIKE '%s%%'",
			qualifyColumn(r.dialect, Column{Table: related.Table, Name: related.PrefixColumn}),
			strings.ToLower(related.Prefix))
	}
	exists := fmt.Sprintf("EXISTS (SELECT 1 FROM %s WHERE %s)", quoteTable(r.dialect, related.Table), where)
	if len(field.JSONPath) == 0 {
		return exists, nil
	}
	flag, err := r.jsonBoolPredicate(field)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("(%s OR %s)", flag, exists), nil
}

func (r *renderer) renderExistsComparison(field Field, op ComparisonOperator, right ValueExpr) (renderResult, error) {
	value, err := expectBool(right)
	if err != nil {
		return renderResult{}, errors.Wrap(err, "existence comparison requires a boolean value")
	}
	predicate, err := r.existsPredicate(field)
	if err != nil {
		return renderResult{}, errors.Wrap(err, "failed to render existence comparison")
	}
	return renderPredicateComparison(field, op, value, predicate)
}

// renderPredicateComparison renders `field == value` or `field != value` for a
// field whose truth is fully described by predicate: the predicate itself when
// the comparison asks for true, its negation when it asks for false.
func renderPredicateComparison(field Field, op ComparisonOperator, value bool, predicate string) (renderResult, error) {
	want := value
	switch op {
	case CompareEq:
	case CompareNeq:
		want = !want
	default:
		return renderResult{}, errors.Errorf("operator %s not supported for field %q", op, field.Name)
	}
	if want {
		return renderResult{sql: predicate}, nil
	}
	return renderResult{sql: fmt.Sprintf("NOT (%s)", predicate)}, nil
}

func (r *renderer) jsonBoolPredicate(field Field) (string, error) {
	expr := jsonExtractExpr(r.dialect, field)
	switch r.dialect {
	case DialectSQLite:
		return fmt.Sprintf("%s IS TRUE", expr), nil
	case DialectMySQL:
		return fmt.Sprintf("COALESCE(%s, JSON_EXTRACT('false', '$')) = JSON_EXTRACT('true', '$')", expr), nil
	case DialectPostgres:
		return fmt.Sprintf("(%s)::boolean IS TRUE", expr), nil
	default:
		return "", errors.Errorf("unsupported dialect %s", r.dialect)
	}
}

func (r *renderer) addArg(value any) string {
	r.placeholderCounter++
	r.args = append(r.args, value)
	if r.dialect == DialectPostgres {
		return fmt.Sprintf("$%d", r.placeholderOffset+r.placeholderCounter)
	}
	return "?"
}

func (r *renderer) addBoolArg(value bool) string {
	var v any
	switch r.dialect {
	case DialectSQLite:
		if value {
			v = 1
		} else {
			v = 0
		}
	default:
		v = value
	}
	return r.addArg(v)
}

func expectLiteral(expr ValueExpr) (any, error) {
	lit, ok := expr.(*LiteralValue)
	if !ok {
		return nil, errors.New("expression must be a literal")
	}
	return lit.Value, nil
}

func expectBool(expr ValueExpr) (bool, error) {
	lit, err := expectLiteral(expr)
	if err != nil {
		return false, err
	}
	value, ok := lit.(bool)
	if !ok {
		return false, errors.New("boolean literal required")
	}
	return value, nil
}

func expectNumericLiteral(expr ValueExpr) (int64, error) {
	lit, err := expectLiteral(expr)
	if err != nil {
		return 0, err
	}
	return toInt64(lit)
}

func toInt64(value any) (int64, error) {
	switch v := value.(type) {
	case int:
		return int64(v), nil
	case int32:
		return int64(v), nil
	case int64:
		return v, nil
	case uint32:
		return int64(v), nil
	case uint64:
		return int64(v), nil
	case float32:
		return int64(v), nil
	case float64:
		return int64(v), nil
	default:
		return 0, errors.Errorf("cannot convert %T to int64", value)
	}
}

func sqlOperator(op ComparisonOperator) string {
	return string(op)
}

func quoteTable(d DialectName, table string) string {
	switch d {
	case DialectPostgres:
		return table
	default:
		return fmt.Sprintf("`%s`", table)
	}
}

func qualifyColumn(d DialectName, col Column) string {
	switch d {
	case DialectPostgres:
		return fmt.Sprintf("%s.%s", col.Table, col.Name)
	default:
		return fmt.Sprintf("`%s`.`%s`", col.Table, col.Name)
	}
}

func jsonPath(field Field) string {
	return "$." + strings.Join(field.JSONPath, ".")
}

func jsonExtractExpr(d DialectName, field Field) string {
	column := qualifyColumn(d, field.Column)
	switch d {
	case DialectSQLite, DialectMySQL:
		return fmt.Sprintf("JSON_EXTRACT(%s, '%s')", column, jsonPath(field))
	case DialectPostgres:
		return buildPostgresJSONAccessor(column, field.JSONPath, true)
	default:
		return ""
	}
}

func jsonArrayExpr(d DialectName, field Field) string {
	column := qualifyColumn(d, field.Column)
	switch d {
	case DialectSQLite, DialectMySQL:
		return fmt.Sprintf("JSON_EXTRACT(%s, '%s')", column, jsonPath(field))
	case DialectPostgres:
		return buildPostgresJSONAccessor(column, field.JSONPath, false)
	default:
		return ""
	}
}

func jsonArrayLengthExpr(d DialectName, field Field) string {
	arrayExpr := jsonArrayExpr(d, field)
	switch d {
	case DialectSQLite:
		return fmt.Sprintf("JSON_ARRAY_LENGTH(COALESCE(%s, JSON_ARRAY()))", arrayExpr)
	case DialectMySQL:
		return fmt.Sprintf("JSON_LENGTH(COALESCE(%s, JSON_ARRAY()))", arrayExpr)
	case DialectPostgres:
		return fmt.Sprintf("jsonb_array_length(COALESCE(%s, '[]'::jsonb))", arrayExpr)
	default:
		return ""
	}
}

func buildPostgresJSONAccessor(base string, path []string, terminalText bool) string {
	expr := base
	for idx, part := range path {
		if idx == len(path)-1 && terminalText {
			expr = fmt.Sprintf("%s->>'%s'", expr, part)
		} else {
			expr = fmt.Sprintf("%s->'%s'", expr, part)
		}
	}
	return expr
}
