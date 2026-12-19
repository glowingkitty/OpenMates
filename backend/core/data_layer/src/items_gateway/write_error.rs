//! Translation of Postgres failures into Directus errors, mirroring
//! `database/errors/dialects/postgres.js` of Directus 11.5.1 (`extractError`).
//! Callers detect duplicate inserts through `RECORD_NOT_UNIQUE` with the
//! `collection` and `field` extensions, so those values must match exactly;
//! anything Directus does not translate stays a 500 carrying the Postgres message.

use axum::http::StatusCode;
use serde_json::{Value, json};
use sqlx::postgres::PgDatabaseError;

use super::error::{DirectusError, GatewayError};

/// First `(...)` group of `text` without the parentheses (JS `/\(([^)]+)\)/g` match 0).
fn first_parens(text: &str) -> Option<&str> {
    let start = text.find('(')?;
    let end = text[start + 1..].find(')')? + start + 1;
    let inner = &text[start + 1..end];
    (!inner.is_empty()).then_some(inner)
}

/// First `"..."` group of `text` without quotes (JS `/"(.*?)"/g` match 0).
fn first_quoted(text: &str) -> Option<&str> {
    let start = text.find('"')?;
    let end = text[start + 1..].find('"')? + start + 1;
    Some(&text[start + 1..end])
}

fn located(
    code: &'static str,
    message: String,
    collection: &str,
    field: Option<&str>,
) -> GatewayError {
    GatewayError::Directus(vec![DirectusError::new(
        StatusCode::BAD_REQUEST,
        code,
        message,
        &[
            ("collection", json!(collection)),
            ("field", field.map_or(Value::Null, |field| json!(field))),
        ],
    )])
}

fn sentence(prefix: &str, collection: &str, field: Option<&str>, tail: &str) -> String {
    let mut message = prefix.to_owned();
    if let Some(field) = field {
        message.push_str(&format!("for field \"{field}\" "));
    }
    message.push_str(&format!("in collection \"{collection}\" {tail}"));
    message
}

/// Map a failed write statement to the error Directus would answer with.
pub(crate) fn translate(error: &sqlx::Error) -> GatewayError {
    translate_statement(error, None)
}

/// [`translate`] for an INSERT or UPDATE on `table`.
///
/// Directus matches the first `"..."` of the knex error message, which starts with
/// the statement (`insert into "t" ...`, `update "t" set ...`). For range and length
/// failures Postgres names no relation, so that quote is the statement's table.
pub(crate) fn translate_on(error: &sqlx::Error, table: &str) -> GatewayError {
    translate_statement(error, Some(table))
}

fn translate_statement(error: &sqlx::Error, statement_table: Option<&str>) -> GatewayError {
    let Some(database) = error
        .as_database_error()
        .and_then(|failure| failure.try_downcast_ref::<PgDatabaseError>())
    else {
        return GatewayError::from_sqlx(error);
    };
    let table = database.table().unwrap_or_default();
    let message = database.message();
    // Directus passes what it does not translate to its handler as the raw error;
    // the Postgres message is the part its admin callers receive after the SQL.
    let untranslated = || GatewayError::DatabaseRejected(message.to_owned());
    match database.code() {
        "23505" => database
            .detail()
            .and_then(first_parens)
            .map(|field| {
                located(
                    "RECORD_NOT_UNIQUE",
                    sentence("Value ", table, Some(field), "has to be unique."),
                    table,
                    Some(field),
                )
            })
            .unwrap_or_else(untranslated),
        "22003" => statement_table
            .or_else(|| first_quoted(message))
            .map(|collection| {
                located(
                    "VALUE_OUT_OF_RANGE",
                    sentence("Numeric value ", collection, None, "is out of range."),
                    collection,
                    None,
                )
            })
            .unwrap_or_else(untranslated),
        "22001" => statement_table
            .or_else(|| first_quoted(message))
            .map(|collection| {
                located(
                    "VALUE_TOO_LONG",
                    sentence("Value ", collection, None, "is too long."),
                    collection,
                    None,
                )
            })
            .unwrap_or_else(untranslated),
        "23502" => match database.column() {
            None => untranslated(),
            Some(column) if message.ends_with("contains null values") => located(
                "CONTAINS_NULL_VALUES",
                format!("Field \"{column}\" in collection \"{table}\" contains null values."),
                table,
                Some(column),
            ),
            Some(column) => located(
                "NOT_NULL_VIOLATION",
                sentence("Value ", table, Some(column), "can't be null."),
                table,
                Some(column),
            ),
        },
        "23503" => database
            .detail()
            .and_then(first_parens)
            .map(|field| {
                located(
                    "INVALID_FOREIGN_KEY",
                    format!("Invalid foreign key for field \"{field}\" in collection \"{table}\"."),
                    table,
                    Some(field),
                )
            })
            .unwrap_or_else(untranslated),
        _ => untranslated(),
    }
}

/// Directus' answer for a failed INSERT: errors it does not translate (for example a
/// trigger's `RAISE EXCEPTION`) reach its handler as the raw knex error, so the 500
/// carries `<knex sql> - <postgres message>` instead of the generic text and has no
/// stack outside development. `columns` are the inserted column names in payload order.
pub(crate) fn translate_insert(
    error: &sqlx::Error,
    table: &str,
    columns: &[String],
    primary: &str,
) -> GatewayError {
    let translated = translate_on(error, table);
    let Some(database) = error
        .as_database_error()
        .and_then(|failure| failure.try_downcast_ref::<PgDatabaseError>())
    else {
        return translated;
    };
    if !matches!(
        translated,
        GatewayError::Internal | GatewayError::DatabaseRejected(_)
    ) {
        return translated;
    }
    GatewayError::Directus(vec![DirectusError::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        "INTERNAL_SERVER_ERROR",
        format!(
            "{} - {}",
            knex_insert_sql(table, columns, primary),
            database.message()
        ),
        &[],
    )])
}

/// The statement text knex builds for `insert ... returning`, with `$n` placeholders.
pub(super) fn knex_insert_sql(table: &str, columns: &[String], primary: &str) -> String {
    if columns.is_empty() {
        return format!("insert into \"{table}\" default values returning \"{primary}\"");
    }
    let names: Vec<String> = columns.iter().map(|name| format!("\"{name}\"")).collect();
    let slots: Vec<String> = (1..=columns.len()).map(|slot| format!("${slot}")).collect();
    format!(
        "insert into \"{table}\" ({}) values ({}) returning \"{primary}\"",
        names.join(", "),
        slots.join(", ")
    )
}

/// `FAILED_VALIDATION` for a required (`kind = "required"`) or non-null field,
/// as thrown by `processPayload` (`permissions/modules/process-payload`).
pub(crate) fn failed_validation(field: &str, kind: &'static str) -> DirectusError {
    let tail = if kind == "required" {
        "Value is required."
    } else {
        "Value can't be null."
    };
    DirectusError::new(
        StatusCode::BAD_REQUEST,
        "FAILED_VALIDATION",
        format!("Validation failed for field \"{field}\". {tail}"),
        &[("field", json!(field)), ("type", json!(kind))],
    )
}
