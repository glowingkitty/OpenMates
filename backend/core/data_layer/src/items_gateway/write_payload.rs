//! Payload preparation for Directus-compatible writes. Mirrors, in order:
//! `permissions/modules/process-payload` (required / non-null field rules, which
//! Directus applies to admins too), lodash `pick` of known columns, and
//! `PayloadService.processValues('create'|'update')` (uuid, date-created,
//! date-updated, cast-csv, JSON stringification of arrays/objects) plus the
//! `processDates` zero-date rule. No activity or revision rows are produced.
//! Specials that need the caller's accountability or hashing are refused.

use std::collections::HashMap;

use serde_json::{Value, value::RawValue};

use super::{
    catalog::{Column, Kind, Special, Table},
    error::GatewayError,
    now::CURRENT,
    serialize::{js_number, reserialize_json},
    write_error::failed_validation,
};

/// Which Directus write action a payload is prepared for.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Action {
    /// `createOne`.
    Create,
    /// `updateMany`.
    Update,
}

/// One payload value after JSON parsing, as the pg driver would receive it.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum Field {
    /// JSON null.
    Null,
    /// JSON boolean (sent as `true`/`false`).
    Bool(bool),
    /// JSON number, already in JS `Number#toString` form.
    Number(String),
    /// JSON string.
    Text(String),
    /// Array or object, stringified like `JSON.stringify(JSON.parse(...))`.
    Json(String),
    /// Server-computed SQL expression (generated uuid or timestamp).
    Sql(String),
}

/// A request record keyed by column name, remembering the request's key order.
///
/// Directus builds INSERT column lists from the payload object, so key order is
/// visible in its error messages. As in JS `JSON.parse`, a duplicate key keeps
/// the position of its first occurrence and the value of its last.
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Record {
    fields: HashMap<String, Field>,
    order: Vec<String>,
}

impl Record {
    pub(super) fn new() -> Self {
        Self::default()
    }

    /// Set `key`; a new key goes after the existing ones.
    pub(super) fn insert(&mut self, key: String, field: Field) {
        if !self.fields.contains_key(&key) {
            self.order.push(key.clone());
        }
        self.fields.insert(key, field);
    }

    pub(super) fn get(&self, key: &str) -> Option<&Field> {
        self.fields.get(key)
    }

    pub(super) fn remove(&mut self, key: &str) -> Option<Field> {
        self.order.retain(|name| name != key);
        self.fields.remove(key)
    }

    /// Position of `key` in request order, `None` when the request did not send it.
    fn position(&self, key: &str) -> Option<usize> {
        self.order.iter().position(|name| name == key)
    }
}

/// The raw members of one JSON object in document order (serde_json's map is unordered).
struct OrderedMembers(Vec<(String, Box<RawValue>)>);

impl<'de> serde::Deserialize<'de> for OrderedMembers {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Members;
        impl<'de> serde::de::Visitor<'de> for Members {
            type Value = OrderedMembers;
            fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
                formatter.write_str("a JSON object")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<Self::Value, A::Error> {
                let mut members = Vec::new();
                while let Some(member) = map.next_entry::<String, Box<RawValue>>()? {
                    members.push(member);
                }
                Ok(OrderedMembers(members))
            }
        }
        deserializer.deserialize_map(Members)
    }
}

/// Parse the raw JSON text of one record.
///
/// # Errors
/// [`GatewayError::InvalidPayload`] when the text is not a JSON object.
pub(super) fn parse_record(raw: &str) -> Result<Record, GatewayError> {
    let invalid = || GatewayError::InvalidPayload("Input should be an object".to_owned());
    let OrderedMembers(members) = serde_json::from_str(raw).map_err(|_| invalid())?;
    let mut record = Record::new();
    for (key, value) in members {
        let text = value.get();
        let field = if text.starts_with('{') || text.starts_with('[') {
            Field::Json(reserialize_json(text).ok_or(GatewayError::Internal)?)
        } else {
            match serde_json::from_str::<Value>(text).map_err(|_| invalid())? {
                Value::Null => Field::Null,
                Value::Bool(flag) => Field::Bool(flag),
                Value::Number(number) => {
                    Field::Number(js_number(number.as_f64().ok_or(GatewayError::Internal)?))
                }
                Value::String(text) => Field::Text(text),
                Value::Array(_) | Value::Object(_) => return Err(GatewayError::Internal),
            }
        };
        record.insert(key, field);
    }
    Ok(record)
}

/// JS truthiness of a payload value (`!value` in the uuid transformer).
fn falsy(field: Option<&Field>) -> bool {
    match field {
        None | Some(Field::Null) | Some(Field::Bool(false)) => true,
        Some(Field::Text(text)) => text.is_empty(),
        Some(Field::Number(number)) => number == "0",
        Some(_) => false,
    }
}

/// `Array.prototype.join(',')` of a stringified JSON array (cast-csv on write).
fn join_csv(json: &str) -> Result<String, GatewayError> {
    let Value::Array(items) =
        serde_json::from_str::<Value>(json).map_err(|_| GatewayError::Internal)?
    else {
        return Err(GatewayError::Internal);
    };
    let mut parts = Vec::with_capacity(items.len());
    for item in items {
        parts.push(match item {
            Value::Null => String::new(),
            Value::Bool(flag) => flag.to_string(),
            Value::Number(number) => js_number(number.as_f64().ok_or(GatewayError::Internal)?),
            Value::String(text) => text,
            Value::Array(_) | Value::Object(_) => return Err(GatewayError::Internal),
        });
    }
    Ok(parts.join(","))
}

/// `/^[.0 :-]{10,}$/`: Directus stores such placeholder dates as NULL.
fn zero_date(text: &str) -> bool {
    text.chars().count() >= 10
        && text
            .chars()
            .all(|c| matches!(c, '.' | '0' | ' ' | ':' | '-'))
}

/// Field rules of `processPayload` for admins: required on create (no default) and non-null.
fn validate(table: &Table, action: Action, record: &Record) -> Result<(), GatewayError> {
    let mut errors = Vec::new();
    for column in &table.columns {
        if column.effectively_nullable() {
            continue;
        }
        let value = record.get(&column.name);
        if action == Action::Create && !column.has_default && value.is_none() {
            errors.push(failed_validation(&column.name, "required"));
        }
        if matches!(value, Some(Field::Null)) {
            errors.push(failed_validation(&column.name, "nnull"));
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(GatewayError::Directus(errors))
    }
}

/// Prepared `(column, value)` pairs ready for INSERT or UPDATE: the request's fields
/// in request order, then values the specials add, in schema order (the key order
/// of Directus' processed payload object, which knex turns into the column list).
///
/// # Errors
/// `FAILED_VALIDATION` for required or null fields; [`GatewayError::Internal`] for a table
/// with validation rules, hash, or accountability specials, which the gateway cannot honor.
pub(super) fn prepare<'t>(
    table: &'t Table,
    action: Action,
    record: &Record,
) -> Result<Vec<(&'t Column, Field)>, GatewayError> {
    if table.has_validation {
        return Err(GatewayError::Internal);
    }
    validate(table, action, record)?;
    let mut prepared = Vec::new();
    for column in &table.columns {
        if action == Action::Update && table.primary.as_deref() == Some(column.name.as_str()) {
            continue;
        }
        let original = record.get(&column.name);
        let mut current: Option<Field> = original.cloned();
        let mut specialised = false;
        for special in &column.specials {
            match special {
                Special::Hash | Special::Accountability => return Err(GatewayError::Internal),
                Special::Uuid if action == Action::Create && falsy(current.as_ref()) => {
                    current = Some(Field::Sql(format!(
                        "gen_random_uuid()::{}",
                        column.write_cast
                    )));
                    specialised = true;
                }
                Special::DateCreated if action == Action::Create => {
                    current = Some(Field::Sql(format!("{CURRENT}::{}", column.write_cast)));
                    specialised = true;
                }
                Special::DateUpdated if action == Action::Update => {
                    current = Some(Field::Sql(format!("{CURRENT}::{}", column.write_cast)));
                    specialised = true;
                }
                Special::CastCsv => {
                    current = match current {
                        Some(Field::Json(json)) => Some(Field::Text(join_csv(&json)?)),
                        Some(Field::Text(text)) => Some(Field::Text(text)),
                        // JS returns undefined: the original value stays untouched.
                        _ => None,
                    };
                    specialised = true;
                }
                _ => {}
            }
        }
        let mut value = if specialised && current.is_none() {
            original.cloned()
        } else {
            current
        };
        if matches!(column.kind, Kind::Timestamp | Kind::DateTime | Kind::Date)
            && let Some(Field::Text(text)) = &value
            && zero_date(text)
        {
            value = Some(Field::Null);
        }
        if let Some(value) = value {
            prepared.push((column, value));
        }
    }
    // Stable: columns the request did not send keep their schema order at the end.
    prepared.sort_by_key(|(column, _)| record.position(&column.name).unwrap_or(usize::MAX));
    Ok(prepared)
}
