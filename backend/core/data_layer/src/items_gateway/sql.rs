//! SQL planning for gateway reads. Identifiers come only from the catalog and
//! every request value is a bound parameter; filter semantics follow Directus'
//! `utils/apply-query.js` (`applyFilterToQuery`) and `database/run-ast/lib/get-db-query.js`:
//! `_eq: null` means IS NULL, `_neq: null` IS NOT NULL, `_null: false` / `_nnull: true`
//! mean IS NOT NULL, `_in` with an empty list matches nothing and `_nin` everything,
//! integer/float/decimal columns coerce values with JS `Number()`, `_neq`/`_n*`
//! operators are `NOT (...)` so NULL rows drop out, and `_contains`-style operators
//! do not escape LIKE wildcards.

use serde_json::Value;

use super::{
    catalog::{Column, Kind, Table},
    error::GatewayError,
    query::Query,
    serialize::{OutCol, js_number, projection},
};

/// One bound parameter, always sent as text and cast in SQL.
#[derive(Debug)]
pub(crate) enum Bind {
    /// Scalar value (NULL when `None`).
    Text(Option<String>),
    /// List for `= ANY` / `<> ALL`.
    List(Vec<Option<String>>),
}

/// A planned read: statement, parameters and the shape of its result rows.
pub(crate) struct Plan {
    /// Full SELECT statement.
    pub(crate) sql: String,
    /// `SELECT count(*)` with the same WHERE clause, for `filter_count`.
    pub(crate) count_sql: String,
    /// Parameters shared by both statements.
    pub(crate) binds: Vec<Bind>,
    /// Output cells in select order.
    pub(crate) cols: Vec<OutCol>,
}

pub(super) fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn invalid(reason: String) -> GatewayError {
    GatewayError::InvalidQuery(reason)
}

struct Builder<'a> {
    table: &'a Table,
    binds: Vec<Bind>,
}

fn coerce(kind: Kind, value: &Value) -> Result<Option<String>, GatewayError> {
    let numeric = matches!(kind, Kind::Int | Kind::Float | Kind::Numeric);
    Ok(match value {
        Value::Null => None,
        Value::Bool(flag) if numeric => Some(if *flag { "1" } else { "0" }.to_owned()),
        Value::Bool(flag) => Some(flag.to_string()),
        Value::Number(number) => Some(js_number(number.as_f64().ok_or(GatewayError::Internal)?)),
        Value::String(text) if numeric => {
            let trimmed = text.trim();
            let parsed = if trimmed.is_empty() {
                Some(0.0)
            } else {
                trimmed.parse::<f64>().ok()
            };
            // Number("abc") is NaN, which Postgres rejects, so Directus answers 500.
            Some(js_number(
                parsed
                    .filter(|n| n.is_finite())
                    .ok_or(GatewayError::Internal)?,
            ))
        }
        Value::String(text) => Some(text.clone()),
        Value::Array(_) | Value::Object(_) => return Err(GatewayError::Internal),
    })
}

fn is_false(value: &Value) -> bool {
    matches!(value, Value::Bool(false)) || matches!(value, Value::String(text) if text == "false")
}

impl Builder<'_> {
    fn bind(&mut self, column: &Column, value: &Value) -> Result<String, GatewayError> {
        // Directus' parseFilter turns `$NOW` into a JS Date before the query is built.
        if let Value::String(text) = value
            && let Some(now) = super::now::expression(text)?
        {
            match column.kind {
                Kind::Timestamp => return Ok(format!("({now})")),
                Kind::DateTime => return Ok(format!("(({now}) AT TIME ZONE 'UTC')")),
                Kind::Date => return Ok(format!("(({now}) AT TIME ZONE 'UTC')::date")),
                _ => {}
            }
        }
        let text = coerce(column.kind, value)?;
        self.binds.push(Bind::Text(text));
        Ok(format!("${}::{}", self.binds.len(), column.cast))
    }

    fn bind_text(&mut self, text: String) -> String {
        self.binds.push(Bind::Text(Some(text)));
        format!("${}::text", self.binds.len())
    }

    fn bind_list(
        &mut self,
        column: &Column,
        value: &Value,
    ) -> Result<Option<String>, GatewayError> {
        let items: Vec<Value> = match value {
            Value::Array(items) => items.clone(),
            Value::String(text) => text
                .split(',')
                .map(|part| Value::String(part.to_owned()))
                .collect(),
            other => vec![other.clone()],
        };
        if items.is_empty() {
            return Ok(None);
        }
        let list = items
            .iter()
            .map(|item| coerce(column.kind, item))
            .collect::<Result<Vec<_>, _>>()?;
        self.binds.push(Bind::List(list));
        let slot = self.binds.len();
        Ok(Some(if column.cast == "text" {
            format!("${slot}::text[]")
        } else {
            format!("${slot}::text[]::{}[]", column.cast)
        }))
    }

    fn node(&mut self, filter: &Value) -> Result<String, GatewayError> {
        let Some(object) = filter.as_object() else {
            return Err(invalid("Invalid filter object".to_owned()));
        };
        let mut parts = Vec::new();
        for (key, value) in object {
            match key.as_str() {
                "_and" | "_or" => {
                    let items = value.as_array().ok_or_else(|| {
                        invalid(format!("\"{key}\" has to be an array of filters"))
                    })?;
                    let joiner = if key == "_and" { " AND " } else { " OR " };
                    let nested = items
                        .iter()
                        .map(|item| self.node(item))
                        .collect::<Result<Vec<_>, _>>()?;
                    if !nested.is_empty() {
                        parts.push(format!("({})", nested.join(joiner)));
                    }
                }
                field => parts.push(self.field(field, value)?),
            }
        }
        Ok(if parts.is_empty() {
            "TRUE".to_owned()
        } else {
            format!("({})", parts.join(" AND "))
        })
    }

    fn field(&mut self, field: &str, value: &Value) -> Result<String, GatewayError> {
        if field.contains('.') || field.contains('(') {
            return Err(invalid(format!(
                "Relational and function filters are not supported by the items gateway (\"{field}\")"
            )));
        }
        let column = self.table.column(field).ok_or(GatewayError::Forbidden)?;
        let reference = format!("{}.{}", quote(&self.table.name), quote(field));
        match value {
            Value::Object(operators) => {
                let mut parts = Vec::new();
                for (operator, operand) in operators {
                    if !operator.starts_with('_') {
                        return Err(invalid(
                            "Relational filters are not supported by the items gateway".to_owned(),
                        ));
                    }
                    parts.push(self.operator(column, &reference, operator, operand)?);
                }
                Ok(if parts.is_empty() {
                    "TRUE".to_owned()
                } else {
                    format!("({})", parts.join(" AND "))
                })
            }
            // Directus treats `{field: value}` as `{field: {_eq: value}}`.
            other => self.operator(column, &reference, "_eq", other),
        }
    }

    fn like(
        &mut self,
        column: &Column,
        reference: &str,
        pattern: String,
        fold: bool,
        negate: bool,
    ) -> Result<String, GatewayError> {
        if !matches!(column.cast, "text" | "varchar" | "bpchar" | "name") {
            return Err(GatewayError::Internal);
        }
        let slot = self.bind_text(pattern);
        let subject = if fold {
            format!("LOWER({reference})")
        } else {
            reference.to_owned()
        };
        let predicate = format!("{subject} LIKE {slot}");
        Ok(if negate {
            format!("NOT ({predicate})")
        } else {
            predicate
        })
    }

    fn operator(
        &mut self,
        column: &Column,
        reference: &str,
        operator: &str,
        value: &Value,
    ) -> Result<String, GatewayError> {
        let is_null = value.is_null();
        match operator {
            "_null" if !is_false(value) => return Ok(format!("{reference} IS NULL")),
            "_nnull" if is_false(value) => return Ok(format!("{reference} IS NULL")),
            "_eq" if is_null => return Ok(format!("{reference} IS NULL")),
            "_nnull" => return Ok(format!("{reference} IS NOT NULL")),
            "_null" => return Ok(format!("{reference} IS NOT NULL")),
            "_neq" if is_null => return Ok(format!("{reference} IS NOT NULL")),
            "_empty" if !is_false(value) => {
                return Ok(format!("({reference} IS NULL OR {reference} = '')"));
            }
            "_nempty" if is_false(value) => {
                return Ok(format!("({reference} IS NULL OR {reference} = '')"));
            }
            "_nempty" | "_empty" => {
                return Ok(format!("({reference} IS NOT NULL AND {reference} != '')"));
            }
            _ => {}
        }
        let text_of = |value: &Value| -> Result<String, GatewayError> {
            Ok(match value {
                Value::String(text) => text.clone(),
                other => coerce(Kind::Text, other)?.unwrap_or_default(),
            })
        };
        match operator {
            "_eq" | "_neq" | "_gt" | "_gte" | "_lt" | "_lte" => {
                let slot = self.bind(column, value)?;
                Ok(match operator {
                    "_eq" => format!("{reference} = {slot}"),
                    "_neq" => format!("NOT ({reference} = {slot})"),
                    "_gt" => format!("{reference} > {slot}"),
                    "_gte" => format!("{reference} >= {slot}"),
                    "_lt" => format!("{reference} < {slot}"),
                    _ => format!("{reference} <= {slot}"),
                })
            }
            "_ieq" | "_nieq" => {
                let slot = self.bind_text(text_of(value)?.to_lowercase());
                Ok(if operator == "_ieq" {
                    format!("LOWER({reference}) = {slot}")
                } else {
                    format!("LOWER({reference}) <> {slot}")
                })
            }
            "_contains" => self.like(
                column,
                reference,
                format!("%{}%", text_of(value)?),
                false,
                false,
            ),
            "_ncontains" => self.like(
                column,
                reference,
                format!("%{}%", text_of(value)?),
                false,
                true,
            ),
            "_icontains" => self.like(
                column,
                reference,
                format!("%{}%", text_of(value)?.to_lowercase()),
                true,
                false,
            ),
            "_nicontains" => self.like(
                column,
                reference,
                format!("%{}%", text_of(value)?.to_lowercase()),
                true,
                true,
            ),
            "_starts_with" => self.like(
                column,
                reference,
                format!("{}%", text_of(value)?),
                false,
                false,
            ),
            "_nstarts_with" => self.like(
                column,
                reference,
                format!("{}%", text_of(value)?),
                false,
                true,
            ),
            "_istarts_with" => self.like(
                column,
                reference,
                format!("{}%", text_of(value)?.to_lowercase()),
                true,
                false,
            ),
            "_nistarts_with" => self.like(
                column,
                reference,
                format!("{}%", text_of(value)?.to_lowercase()),
                true,
                true,
            ),
            "_ends_with" => self.like(
                column,
                reference,
                format!("%{}", text_of(value)?),
                false,
                false,
            ),
            "_nends_with" => self.like(
                column,
                reference,
                format!("%{}", text_of(value)?),
                false,
                true,
            ),
            "_iends_with" => self.like(
                column,
                reference,
                format!("%{}", text_of(value)?.to_lowercase()),
                true,
                false,
            ),
            "_niends_with" => self.like(
                column,
                reference,
                format!("%{}", text_of(value)?.to_lowercase()),
                true,
                true,
            ),
            // Directus' validate-query (validateList) refuses an empty JSON
            // array for list operators before any SQL; a query-string `""`
            // was already split into `[""]` by parseFilter and passes.
            "_in" | "_nin" | "_between" | "_nbetween" if matches!(value, Value::Array(items) if items.is_empty()) => {
                Err(invalid(format!(
                    "\"{operator}\" has to be an array of values"
                )))
            }
            "_in" => Ok(match self.bind_list(column, value)? {
                Some(list) => format!("{reference} = ANY ({list})"),
                None => "FALSE".to_owned(),
            }),
            "_nin" => Ok(match self.bind_list(column, value)? {
                Some(list) => format!("{reference} <> ALL ({list})"),
                None => "TRUE".to_owned(),
            }),
            "_between" | "_nbetween" => {
                let bounds: Vec<Value> = match value {
                    Value::Array(items) => items.clone(),
                    Value::String(text) => text
                        .split(',')
                        .map(|part| Value::String(part.to_owned()))
                        .collect(),
                    _ => Vec::new(),
                };
                if bounds.len() != 2 {
                    // Directus drops the condition when the pair is malformed.
                    return Ok("TRUE".to_owned());
                }
                let low = self.bind(column, &bounds[0])?;
                let high = self.bind(column, &bounds[1])?;
                let predicate = format!("{reference} BETWEEN {low} AND {high}");
                Ok(if operator == "_between" {
                    predicate
                } else {
                    format!("NOT ({predicate})")
                })
            }
            other => Err(invalid(format!(
                "\"{other}\" is not a valid filter operator"
            ))),
        }
    }
}

fn select_columns(table: &Table, query: &Query) -> Result<Vec<OutCol>, GatewayError> {
    let mut cols: Vec<OutCol> = Vec::new();
    let mut push = |column: &Column| {
        if !cols
            .iter()
            .any(|existing| existing.nest.is_none() && existing.key == column.name)
        {
            cols.push(OutCol {
                key: column.name.clone(),
                nest: None,
                kind: column.kind,
                specials: column.specials.clone(),
            });
        }
    };
    let default_fields = vec!["*".to_owned()];
    for field in query.fields.as_ref().unwrap_or(&default_fields) {
        if field == "*" {
            table.columns.iter().for_each(&mut push);
        } else if field.contains('.') || field.contains('*') {
            return Err(invalid(format!(
                "Relational and wildcard fields are not supported by the items gateway (\"{field}\")"
            )));
        } else {
            push(table.column(field).ok_or(GatewayError::Forbidden)?);
        }
    }
    Ok(cols)
}

/// Check a primary key before it reaches SQL (Directus `validateKeys`).
pub(super) fn valid_key(kind: Kind, key: &str) -> bool {
    match kind {
        Kind::Uuid => key.len() == 36 && key.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'),
        Kind::Int | Kind::BigInt => key.parse::<i64>().is_ok(),
        _ => true,
    }
}

/// The sort Directus applies. `get-ast-from-query.js`: a missing `sort` becomes
/// `getAllowedSort` (group[0] when grouping, else the collection's `sort_field`, else
/// the primary key), and an aggregate without `groupBy` drops the sort entirely,
/// even an explicit one.
pub(crate) fn effective_sort(table: &Table, query: &Query) -> Vec<(String, bool)> {
    if !query.aggregate.is_empty() && query.group.is_empty() {
        return Vec::new();
    }
    if !query.sort.is_empty() {
        return query.sort.clone();
    }
    let default = query
        .group
        .first()
        .or(table.sort_field.as_ref())
        .or(table.primary.as_ref());
    default
        .map(|name| vec![(name.clone(), false)])
        .unwrap_or_default()
}

/// Plan a read of `table`. `key` restricts the read to one primary key.
///
/// # Errors
/// [`GatewayError::Forbidden`] for unknown fields, [`GatewayError::InvalidQuery`] for
/// unsupported or malformed query features, [`GatewayError::InvalidPayload`] for a bad key.
pub(crate) fn plan(
    table: &Table,
    query: &Query,
    default_limit: i64,
    key: Option<&str>,
) -> Result<Plan, GatewayError> {
    let mut builder = Builder {
        table,
        binds: Vec::new(),
    };
    let mut conditions = Vec::new();
    if let Some(filter) = &query.filter {
        conditions.push(builder.node(filter)?);
    }
    if let Some(key) = key {
        let primary = table
            .primary
            .as_deref()
            .and_then(|name| table.column(name))
            .ok_or(GatewayError::Forbidden)?;
        if !valid_key(primary.kind, key) {
            return Err(GatewayError::InvalidPayload(
                "Invalid primary key".to_owned(),
            ));
        }
        let slot = builder.bind(primary, &Value::String(key.to_owned()))?;
        conditions.push(format!(
            "{}.{} = {slot}",
            quote(&table.name),
            quote(&primary.name)
        ));
    }
    let from = format!("FROM \"public\".{}", quote(&table.name));
    let where_sql = if conditions.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", conditions.join(" AND "))
    };

    let mut cols = Vec::new();
    let mut expressions = Vec::new();
    let mut group_by = Vec::new();
    let aggregated = !query.aggregate.is_empty() || !query.group.is_empty();
    if aggregated {
        for name in &query.group {
            let column = table.column(name).ok_or(GatewayError::Forbidden)?;
            let reference = format!("{}.{}", quote(&table.name), quote(name));
            expressions.push(projection(column.kind, &reference));
            group_by.push(reference);
            cols.push(OutCol {
                key: name.clone(),
                nest: None,
                kind: column.kind,
                specials: column.specials.clone(),
            });
        }
        for (operation, fields) in &query.aggregate {
            for field in fields {
                if operation == "countAll" || (operation == "count" && field == "*") {
                    expressions.push("count(*)::text".to_owned());
                    cols.push(OutCol {
                        key: operation.clone(),
                        nest: None,
                        kind: Kind::BigInt,
                        specials: Vec::new(),
                    });
                    continue;
                }
                let column = table.column(field).ok_or(GatewayError::Forbidden)?;
                let reference = format!("{}.{}", quote(&table.name), quote(field));
                let (expression, kind) = match operation.as_str() {
                    "count" => (format!("count({reference})::text"), Kind::BigInt),
                    "countDistinct" => (format!("count(DISTINCT {reference})::text"), Kind::BigInt),
                    "sum" | "sumDistinct" | "avg" | "avgDistinct" => {
                        let function = if operation.starts_with("sum") {
                            "sum"
                        } else {
                            "avg"
                        };
                        let distinct = if operation.ends_with("Distinct") {
                            "DISTINCT "
                        } else {
                            ""
                        };
                        // float columns aggregate to float8 (JSON number), integers/numerics to strings.
                        let kind = if column.kind == Kind::Float {
                            Kind::Float
                        } else {
                            Kind::BigInt
                        };
                        (format!("{function}({distinct}{reference})::text"), kind)
                    }
                    "min" | "max" => (
                        projection(column.kind, &format!("{operation}({reference})")),
                        column.kind,
                    ),
                    other => {
                        return Err(invalid(format!(
                            "\"{other}\" is not a valid aggregate function"
                        )));
                    }
                };
                expressions.push(expression);
                cols.push(OutCol {
                    key: field.clone(),
                    nest: Some(operation.clone()),
                    kind,
                    specials: Vec::new(),
                });
            }
        }
    } else {
        cols = select_columns(table, query)?;
        for col in &cols {
            let reference = format!("{}.{}", quote(&table.name), quote(&col.key));
            expressions.push(projection(col.kind, &reference));
        }
    }
    if expressions.is_empty() {
        return Err(invalid("No fields selected".to_owned()));
    }

    let mut sql = format!("SELECT {} {from}{where_sql}", expressions.join(", "));
    if !group_by.is_empty() {
        sql.push_str(&format!(" GROUP BY {}", group_by.join(", ")));
    }
    let sort = effective_sort(table, query);
    if !sort.is_empty() {
        let mut keys = Vec::new();
        for (name, descending) in &sort {
            table.column(name).ok_or(GatewayError::Forbidden)?;
            keys.push(format!(
                "{}.{} {}",
                quote(&table.name),
                quote(name),
                if *descending { "DESC" } else { "ASC" }
            ));
        }
        sql.push_str(&format!(" ORDER BY {}", keys.join(", ")));
    }
    // Directus applies QUERY_LIMIT_DEFAULT when no limit is given; -1 removes the limit.
    let limit = match query.limit {
        Some(-1.0) => None,
        Some(value) if value >= 0.0 => Some(value as i64),
        Some(_) => {
            return Err(invalid(
                "\"limit\" has to be -1 or a non-negative integer".to_owned(),
            ));
        }
        None => Some(default_limit),
    };
    if let Some(limit) = limit {
        sql.push_str(&format!(" LIMIT {limit}"));
    }
    // A page overrides an offset, and only applies to a non-zero finite limit.
    let offset = match (query.page, limit) {
        (Some(page), Some(limit)) if page != 0.0 && limit != 0 => {
            Some((limit as f64 * (page - 1.0)) as i64)
        }
        _ => query.offset.map(|value| value as i64),
    };
    if let Some(offset) = offset.filter(|offset| *offset > 0) {
        sql.push_str(&format!(" OFFSET {offset}"));
    }
    let count_sql = format!("SELECT count(*)::text {from}{where_sql}");
    Ok(Plan {
        sql,
        count_sql,
        binds: builder.binds,
        cols,
    })
}

/// Plan the `total_count` statement (no filter).
pub(crate) fn total_count_sql(table: &Table) -> String {
    format!(
        "SELECT count(*)::text FROM \"public\".{}",
        quote(&table.name)
    )
}
