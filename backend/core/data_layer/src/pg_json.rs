//! Type-driven JSON encoding of Postgres rows for the chat hot-read workloads.
//! It reproduces what the node `pg` driver hands the Directus extensions: 16/32-bit
//! integers as numbers, 64-bit integers as strings, JSON columns parsed, text as strings.
//! Unsupported column types fail closed so a schema change cannot leak a wrong shape.

use axum::http::StatusCode;
use serde_json::{Map, Value};
use sqlx::{Column, Row, TypeInfo, postgres::PgRow};

/// Encode one row as a JSON object keyed by column name.
///
/// # Errors
/// Returns 503 when a column has a type this workload does not read (selects must
/// cast other types, such as `uuid`, to `text`).
pub(crate) fn row_json(row: &PgRow) -> Result<Value, StatusCode> {
    let mut object = Map::with_capacity(row.columns().len());
    for (index, column) in row.columns().iter().enumerate() {
        let unavailable = |_: sqlx::Error| StatusCode::SERVICE_UNAVAILABLE;
        let value = match column.type_info().name() {
            "INT2" => row
                .try_get::<Option<i16>, _>(index)
                .map_err(unavailable)?
                .map_or(Value::Null, Value::from),
            "INT4" => row
                .try_get::<Option<i32>, _>(index)
                .map_err(unavailable)?
                .map_or(Value::Null, Value::from),
            // The pg driver returns bigint as a decimal string to avoid precision loss.
            "INT8" => row
                .try_get::<Option<i64>, _>(index)
                .map_err(unavailable)?
                .map_or(Value::Null, |number| Value::from(number.to_string())),
            "BOOL" => row
                .try_get::<Option<bool>, _>(index)
                .map_err(unavailable)?
                .map_or(Value::Null, Value::from),
            "TEXT" | "VARCHAR" | "BPCHAR" | "NAME" => row
                .try_get::<Option<String>, _>(index)
                .map_err(unavailable)?
                .map_or(Value::Null, Value::from),
            "JSON" | "JSONB" => row
                .try_get::<Option<Value>, _>(index)
                .map_err(unavailable)?
                .unwrap_or(Value::Null),
            _ => return Err(StatusCode::SERVICE_UNAVAILABLE),
        };
        object.insert(column.name().to_owned(), value);
    }
    Ok(Value::Object(object))
}
