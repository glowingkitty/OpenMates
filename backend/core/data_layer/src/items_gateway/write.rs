//! Directus-compatible writes: `POST`, `PATCH` and `DELETE` on `/items/{collection}`
//! and `/items/{collection}/{id}`, answered straight from Postgres through the
//! separately permissioned writer pool. Mirrors `controllers/items.js` and
//! `services/items.js` of Directus 11.5.1: one transaction per request
//! (`createMany`/`updateMany`/`updateBatch`/`deleteMany` are transactional), the
//! created or updated rows are re-read after commit with the request's `fields`
//! (`readOne`/`readMany`), `204` when nothing readable remains or for deletes, and
//! `PATCH {keys,data}` applies its URL `filter` only to that re-read, never to the
//! UPDATE. Preserve collection accountability in the same transaction.

use crate::{permits::BoundedAcquire, write_accountability::Audit};

use std::{collections::HashMap, sync::Arc};

use axum::{
    body::Bytes,
    http::{Method, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json, value::RawValue};
use sqlx::{PgPool, Row};
use zeroize::Zeroizing;

use super::{
    Gateway, bind_all,
    catalog::{Column, Kind, Table},
    error::GatewayError,
    query::{Query, parse_qs},
    read, serialize,
    sql::{self, Bind, quote, valid_key},
    write_error::{translate, translate_insert, translate_on},
    write_payload::{Action, Field, Record, parse_record, prepare},
};
use crate::REQUEST_TIMEOUT;

/// Writer pool and service token of the gateway's mutation workload.
#[derive(Clone)]
pub(super) struct Writer {
    pub(super) pool: PgPool,
    pub(super) token: Arc<Zeroizing<String>>,
}

type Tx = sqlx::Transaction<'static, sqlx::Postgres>;

fn invalid(reason: &str) -> GatewayError {
    GatewayError::InvalidPayload(reason.to_owned())
}

fn primary(table: &Table) -> Result<&Column, GatewayError> {
    table
        .primary
        .as_deref()
        .and_then(|name| table.column(name))
        .ok_or(GatewayError::Forbidden)
}

/// Directus `validateKeys`: a malformed uuid/integer key is FORBIDDEN.
fn check_keys(pk: &Column, keys: &[String]) -> Result<(), GatewayError> {
    if keys.iter().all(|key| match pk.kind {
        Kind::Uuid | Kind::Int => valid_key(pk.kind, key),
        _ => true,
    }) {
        Ok(())
    } else {
        Err(GatewayError::Forbidden)
    }
}

fn key_text(value: &Value) -> Result<String, GatewayError> {
    match value {
        Value::String(text) => Ok(text.clone()),
        Value::Number(number) => Ok(serialize::js_number(
            number.as_f64().ok_or(GatewayError::Internal)?,
        )),
        _ => Err(invalid("Invalid key")),
    }
}

fn text_of(field: &Field) -> Option<String> {
    match field {
        Field::Null | Field::Sql(_) => None,
        Field::Bool(flag) => Some(flag.to_string()),
        Field::Number(text) | Field::Text(text) | Field::Json(text) => Some(text.clone()),
    }
}

fn body_text(body: &Bytes) -> Result<&str, GatewayError> {
    let text = std::str::from_utf8(body).map_err(|_| invalid("Invalid JSON body"))?;
    Ok(if text.trim().is_empty() { "{}" } else { text })
}

async fn finish<T>(tx: Tx, outcome: Result<T, GatewayError>) -> Result<T, GatewayError> {
    match outcome {
        Ok(value) => {
            tx.commit().await.map_err(|error| translate(&error))?;
            Ok(value)
        }
        Err(error) => {
            // The error already describes the failure; a failed rollback changes nothing.
            let _ = tx.rollback().await;
            Err(error)
        }
    }
}

/// Insert one record (`createOne`) and return its primary key as text.
async fn insert_one(tx: &mut Tx, table: &Table, record: &Record) -> Result<String, GatewayError> {
    let pk = primary(table)?;
    let cells = prepare(table, Action::Create, record)?;
    let mut binds = Vec::new();
    let (mut names, mut values) = (Vec::new(), Vec::new());
    for (column, field) in &cells {
        if column.name == pk.name
            && let Some(key) = text_of(field).filter(|key| !key.is_empty())
        {
            check_keys(pk, std::slice::from_ref(&key))?;
            // Directus resets the serial sequence after a manual numeric key; not mirrored.
            if matches!(pk.kind, Kind::Int | Kind::BigInt) && pk.has_default {
                return Err(GatewayError::Internal);
            }
        }
        names.push(quote(&column.name));
        values.push(match field {
            Field::Sql(expression) => expression.clone(),
            other => {
                binds.push(Bind::Text(text_of(other)));
                format!("${}::{}", binds.len(), column.write_cast)
            }
        });
    }
    let target = format!("\"public\".{}", quote(&table.name));
    let sql = if names.is_empty() {
        format!(
            "INSERT INTO {target} DEFAULT VALUES RETURNING {}::text",
            quote(&pk.name)
        )
    } else {
        format!(
            "INSERT INTO {target} ({}) VALUES ({}) RETURNING {}::text",
            names.join(", "),
            values.join(", "),
            quote(&pk.name)
        )
    };
    let rows = bind_all(sqlx::query(&sql), &binds)
        .fetch_all(&mut **tx)
        .await
        .map_err(|error| {
            let columns: Vec<String> = cells
                .iter()
                .map(|(column, _)| column.name.clone())
                .collect();
            translate_insert(&error, &table.name, &columns, &pk.name)
        })?;
    let key = rows
        .first()
        .and_then(|row| row.try_get::<String, _>(0).ok())
        .ok_or(GatewayError::Internal)?;
    let fields = cells
        .iter()
        .filter(|(column, _)| record.contains_key(&column.name))
        .map(|(column, field)| (*column, field))
        .collect::<Vec<_>>();
    audit_rows(tx, table, std::slice::from_ref(&key), "create", &fields).await?;
    Ok(key)
}

fn key_list(pk: &Column, keys: &[String], binds: &mut Vec<Bind>) -> String {
    binds.push(Bind::List(
        keys.iter().map(|key| Some(key.clone())).collect(),
    ));
    let slot = binds.len();
    if pk.cast == "text" {
        format!("{} = ANY (${slot}::text[])", quote(&pk.name))
    } else {
        format!("{} = ANY (${slot}::text[]::{}[])", quote(&pk.name), pk.cast)
    }
}

// Read the locked row with the same serialization as the REST response. A
// create revision contains the submitted fields; an update also saves a
// snapshot of the resulting row.
async fn audit_rows(
    tx: &mut Tx,
    table: &Table,
    keys: &[String],
    action: &str,
    delta_fields: &[(&Column, &Field)],
) -> Result<(), GatewayError> {
    let audit = Audit::load(tx, &table.name)
        .await
        .map_err(|error| translate(&error))?;
    if audit == Audit::Disabled {
        return Ok(());
    }
    if audit == Audit::Activity || action == "delete" || delta_fields.is_empty() {
        for key in keys {
            audit
                .append(tx, &table.name, key, action, None)
                .await
                .map_err(|error| translate(&error))?;
        }
        return Ok(());
    }
    let pk = primary(table)?;
    let columns: Vec<_> = table
        .columns
        .iter()
        .map(|column| serialize::OutCol {
            key: column.name.clone(),
            nest: None,
            kind: column.kind,
            specials: column.specials.clone(),
        })
        .collect();
    let projection = columns
        .iter()
        .map(|column| serialize::projection(column.kind, &quote(&column.key)))
        .collect::<Vec<_>>()
        .join(", ");
    let mut binds = Vec::new();
    let condition = key_list(pk, keys, &mut binds);
    let sql = format!(
        "SELECT {projection} FROM public.{} WHERE {condition}",
        quote(&table.name)
    );
    let rows = bind_all(sqlx::query(&sql), &binds)
        .fetch_all(&mut **tx)
        .await
        .map_err(|error| translate(&error))?;
    for row in rows {
        let snapshot: Value = serde_json::from_str(&serialize::encode_row(&columns, &row)?)
            .map_err(|_| GatewayError::Internal)?;
        let key = key_text(snapshot.get(&pk.name).ok_or(GatewayError::Internal)?)?;
        let delta: Value = delta_fields
            .iter()
            .filter_map(|(column, input)| {
                let mut value = snapshot.get(&column.name)?.clone();
                // Directus stringifies updated JSON before storing the delta.
                // Fields with a read transformer still use their decoded
                // snapshot value so that concealment and JSON casts apply.
                if action == "update"
                    && column.kind == Kind::Json
                    && column.specials.is_empty()
                    && let Field::Json(text) | Field::Text(text) = input
                {
                    value = Value::String(text.clone());
                }
                Some((column.name.clone(), value))
            })
            .collect::<serde_json::Map<_, _>>()
            .into();
        let data = if action == "create" {
            &delta
        } else {
            &snapshot
        };
        audit
            .append(tx, &table.name, &key, action, Some((data, &delta)))
            .await
            .map_err(|error| translate(&error))?;
    }
    Ok(())
}

/// `updateMany`: apply one change to every key (the primary key is never updated).
async fn update_keys(
    tx: &mut Tx,
    table: &Table,
    keys: &[String],
    record: &Record,
) -> Result<(), GatewayError> {
    let pk = primary(table)?;
    check_keys(pk, keys)?;
    let cells = prepare(table, Action::Update, record)?;
    if keys.is_empty() {
        return Ok(());
    }
    if cells.is_empty() {
        return audit_rows(tx, table, keys, "update", &[]).await;
    }
    let mut binds = Vec::new();
    let sets: Vec<String> = cells
        .iter()
        .map(|(column, field)| match field {
            Field::Sql(expression) => format!("{} = {expression}", quote(&column.name)),
            other => {
                binds.push(Bind::Text(text_of(other)));
                format!(
                    "{} = ${}::{}",
                    quote(&column.name),
                    binds.len(),
                    column.write_cast
                )
            }
        })
        .collect();
    let condition = key_list(pk, keys, &mut binds);
    let sql = format!(
        "UPDATE \"public\".{} SET {} WHERE {condition}",
        quote(&table.name),
        sets.join(", ")
    );
    bind_all(sqlx::query(&sql), &binds)
        .execute(&mut **tx)
        .await
        .map_err(|error| translate_on(&error, &table.name))?;
    let fields = cells
        .iter()
        .map(|(column, field)| (*column, field))
        .collect::<Vec<_>>();
    audit_rows(tx, table, keys, "update", &fields).await
}

async fn delete_keys(tx: &mut Tx, table: &Table, keys: &[String]) -> Result<(), GatewayError> {
    let pk = primary(table)?;
    check_keys(pk, keys)?;
    if keys.is_empty() {
        return Ok(());
    }
    let mut binds = Vec::new();
    let condition = key_list(pk, keys, &mut binds);
    let sql = format!(
        "DELETE FROM \"public\".{} WHERE {condition}",
        quote(&table.name)
    );
    bind_all(sqlx::query(&sql), &binds)
        .execute(&mut **tx)
        .await
        .map_err(|error| translate(&error))?;
    audit_rows(tx, table, keys, "delete", &[]).await
}

/// `getKeysByQuery`: primary keys matching the request's `query` (default limit applies).
async fn keys_by_query(
    gateway: &Gateway,
    tx: &mut Tx,
    table: &Table,
    raw: &Value,
) -> Result<Vec<String>, GatewayError> {
    let pk = primary(table)?;
    let mut query = Query::from_value(raw)?;
    query.fields = Some(vec![pk.name.clone()]);
    query.meta.clear();
    query.aggregate.clear();
    query.group.clear();
    let plan = sql::plan(table, &query, gateway.default_limit, None)?;
    // Keep the predicate true through the mutation. PostgreSQL rechecks it
    // after waiting for any concurrent writer that changed the matching row.
    let sql = format!("{} FOR UPDATE", plan.sql);
    let rows = bind_all(sqlx::query(&sql), &plan.binds)
        .fetch_all(&mut **tx)
        .await
        .map_err(|error| translate(&error))?;
    let mut keys = Vec::with_capacity(rows.len());
    for row in &rows {
        let encoded = serialize::encode_row(&plan.cols, row)?;
        let value: Value = serde_json::from_str(&encoded).map_err(|_| GatewayError::Internal)?;
        keys.push(key_text(
            value.get(&pk.name).ok_or(GatewayError::Internal)?,
        )?);
    }
    Ok(keys)
}

fn no_content() -> Response {
    StatusCode::NO_CONTENT.into_response()
}

/// `readMany(keys, query)`: the request's filter ANDed with the keys, limit = key count.
async fn respond_many(
    gateway: &Gateway,
    table: &Table,
    mut query: Query,
    keys: &[String],
) -> Result<Response, GatewayError> {
    let pk = primary(table)?;
    // Directus builds this key filter internally, past validate-query's refusal of an
    // empty `_in`, so a query that matched nothing reads back as an empty list.
    if keys.is_empty() {
        return Ok(axum::Json(json!({ "data": [] })).into_response());
    }
    query.meta.clear();
    let by_key = json!({ pk.name.clone(): { "_in": keys } });
    let rest = query.filter.take().unwrap_or_else(|| json!({}));
    query.filter = Some(json!({ "_and": [by_key, rest] }));
    if !keys.is_empty() && query.limit.is_none_or(|limit| limit == 0.0) {
        query.limit = Some(keys.len() as f64);
    }
    read(gateway, table, &query, None).await
}

/// `readOne(key, query)`; a missing or filtered-out row answers 204 (Directus catches FORBIDDEN).
async fn respond_one(
    gateway: &Gateway,
    table: &Table,
    mut query: Query,
    key: &str,
) -> Result<Response, GatewayError> {
    query.meta.clear();
    match read(gateway, table, &query, Some(key)).await {
        Err(GatewayError::Forbidden) => Ok(no_content()),
        other => other,
    }
}

fn request_query(uri: &Uri) -> Result<Query, GatewayError> {
    Query::from_value(&parse_qs(uri.query().unwrap_or("")))
}

/// Parsed body of a batch `PATCH`/`DELETE` (`validateBatch` + Joi schema).
enum Batch {
    Items(Vec<Box<RawValue>>),
    Keys(Vec<String>, Option<Box<RawValue>>),
    Query(Value, Option<Box<RawValue>>),
}

fn parse_batch(text: &str, update: bool) -> Result<Batch, GatewayError> {
    if text.trim_start().starts_with('[') {
        return Ok(Batch::Items(
            serde_json::from_str(text).map_err(|_| invalid("Invalid JSON body"))?,
        ));
    }
    let map: HashMap<String, Box<RawValue>> =
        serde_json::from_str(text).map_err(|_| invalid("Invalid JSON body"))?;
    for name in map.keys() {
        if !matches!(name.as_str(), "keys" | "query") && !(update && name == "data") {
            return Err(GatewayError::InvalidPayload(format!(
                "\"{name}\" is not allowed"
            )));
        }
    }
    let keys = match map.get("keys") {
        Some(raw) => match serde_json::from_str::<Value>(raw.get()) {
            Ok(Value::Array(items)) => {
                Some(items.iter().map(key_text).collect::<Result<Vec<_>, _>>()?)
            }
            _ => return Err(invalid("\"keys\" must be an array")),
        },
        None => None,
    };
    let query = match map.get("query") {
        Some(raw) => match serde_json::from_str::<Value>(raw.get()) {
            Ok(value @ Value::Object(_)) => Some(value),
            _ => return Err(invalid("\"query\" must be of type object")),
        },
        None => None,
    };
    let data = map
        .get("data")
        .map(|raw| RawValue::from_string(raw.get().to_owned()));
    let data = data.transpose().map_err(|_| GatewayError::Internal)?;
    if update {
        match &data {
            None => return Err(invalid("\"data\" is required")),
            Some(raw) if !raw.get().starts_with('{') => {
                return Err(invalid("\"data\" must be of type object"));
            }
            Some(_) => {}
        }
    }
    match (keys, query) {
        (Some(_), Some(_)) => Err(invalid(
            "\"value\" contains a conflict between exclusive peers [query, keys]",
        )),
        (None, None) => Err(invalid(
            "\"value\" must contain at least one of [query, keys]",
        )),
        (Some(keys), None) => Ok(Batch::Keys(keys, data)),
        (None, Some(query)) => Ok(Batch::Query(query, data)),
    }
}

/// Handle `POST`/`PATCH`/`DELETE` on `/items/{collection}`.
pub(super) async fn collection(
    gateway: &Gateway,
    writer: &Writer,
    table: &Table,
    method: &Method,
    uri: &Uri,
    body: &Bytes,
) -> Result<Response, GatewayError> {
    let query = request_query(uri)?;
    let text = body_text(body)?;
    let work = async {
        let permit = gateway
            .permits
            .acquire_bounded()
            .await
            .map_err(|_| GatewayError::Unavailable)?;
        let mut tx = writer
            .pool
            .begin()
            .await
            .map_err(|error| translate(&error))?;
        let outcome = match *method {
            Method::POST => create(&mut tx, table, text).await.map(Done::Created),
            Method::PATCH => patch(gateway, &mut tx, table, text)
                .await
                .map(Done::Updated),
            Method::DELETE => remove(gateway, &mut tx, table, text)
                .await
                .map(|()| Done::Deleted),
            _ => Err(GatewayError::Forbidden),
        };
        let done = finish(tx, outcome).await?;
        drop(permit);
        Ok::<_, GatewayError>(done)
    };
    let done = tokio::time::timeout(REQUEST_TIMEOUT, work)
        .await
        .map_err(|_| GatewayError::Unavailable)??;
    match done {
        Done::Created((keys, many)) if many => respond_many(gateway, table, query, &keys).await,
        Done::Created((keys, _)) => {
            respond_one(
                gateway,
                table,
                query,
                keys.first().ok_or(GatewayError::Internal)?,
            )
            .await
        }
        Done::Updated(keys) => respond_many(gateway, table, query, &keys).await,
        Done::Deleted => Ok(no_content()),
    }
}

enum Done {
    Created((Vec<String>, bool)),
    Updated(Vec<String>),
    Deleted,
}

async fn create(
    tx: &mut Tx,
    table: &Table,
    text: &str,
) -> Result<(Vec<String>, bool), GatewayError> {
    let (records, many) = if text.trim_start().starts_with('[') {
        let items: Vec<Box<RawValue>> =
            serde_json::from_str(text).map_err(|_| invalid("Invalid JSON body"))?;
        let parsed = items
            .iter()
            .map(|raw| parse_record(raw.get()))
            .collect::<Result<Vec<_>, _>>()?;
        (parsed, true)
    } else {
        (vec![parse_record(text)?], false)
    };
    let mut keys = Vec::with_capacity(records.len());
    for record in &records {
        keys.push(insert_one(tx, table, record).await?);
    }
    Ok((keys, many))
}

async fn patch(
    gateway: &Gateway,
    tx: &mut Tx,
    table: &Table,
    text: &str,
) -> Result<Vec<String>, GatewayError> {
    let pk = primary(table)?;
    match parse_batch(text, true)? {
        Batch::Items(items) => {
            let mut keys = Vec::new();
            for raw in &items {
                let mut record = parse_record(raw.get())?;
                let key = match record.remove(&pk.name) {
                    Some(Field::Text(key) | Field::Number(key))
                        if !key.is_empty() && key != "0" =>
                    {
                        key
                    }
                    _ => return Err(invalid("Item in update misses primary key")),
                };
                update_keys(tx, table, std::slice::from_ref(&key), &record).await?;
                keys.push(key);
            }
            Ok(keys)
        }
        Batch::Keys(keys, data) => {
            let record = parse_record(data.ok_or(GatewayError::Internal)?.get())?;
            update_keys(tx, table, &keys, &record).await?;
            Ok(keys)
        }
        Batch::Query(raw_query, data) => {
            let record = parse_record(data.ok_or(GatewayError::Internal)?.get())?;
            let keys = keys_by_query(gateway, tx, table, &raw_query).await?;
            update_keys(tx, table, &keys, &record).await?;
            Ok(keys)
        }
    }
}

async fn remove(
    gateway: &Gateway,
    tx: &mut Tx,
    table: &Table,
    text: &str,
) -> Result<(), GatewayError> {
    let keys = match parse_batch(text, false)? {
        Batch::Items(items) => items
            .iter()
            .map(|raw| {
                serde_json::from_str::<Value>(raw.get())
                    .map_err(|_| invalid("Invalid JSON body"))
                    .and_then(|value| key_text(&value))
            })
            .collect::<Result<Vec<_>, _>>()?,
        Batch::Keys(keys, _) => keys,
        Batch::Query(raw_query, _) => keys_by_query(gateway, tx, table, &raw_query).await?,
    };
    delete_keys(tx, table, &keys).await
}

/// Handle `PATCH`/`DELETE` on `/items/{collection}/{id}`.
pub(super) async fn item(
    gateway: &Gateway,
    writer: &Writer,
    table: &Table,
    method: &Method,
    key: &str,
    uri: &Uri,
    body: &Bytes,
) -> Result<Response, GatewayError> {
    let query = request_query(uri)?;
    let pk = primary(table)?;
    check_keys(pk, &[key.to_owned()])?;
    let update = match *method {
        Method::PATCH => Some(parse_record(body_text(body)?)?),
        Method::DELETE => None,
        _ => return Err(GatewayError::Forbidden),
    };
    let work = async {
        let permit = gateway
            .permits
            .acquire_bounded()
            .await
            .map_err(|_| GatewayError::Unavailable)?;
        let mut tx = writer
            .pool
            .begin()
            .await
            .map_err(|error| translate(&error))?;
        let keys = [key.to_owned()];
        let outcome = match &update {
            Some(record) => update_keys(&mut tx, table, &keys, record).await,
            None => delete_keys(&mut tx, table, &keys).await,
        };
        finish(tx, outcome).await?;
        drop(permit);
        Ok::<_, GatewayError>(())
    };
    tokio::time::timeout(REQUEST_TIMEOUT, work)
        .await
        .map_err(|_| GatewayError::Unavailable)??;
    if update.is_some() {
        respond_one(gateway, table, query, key).await
    } else {
        Ok(no_content())
    }
}
