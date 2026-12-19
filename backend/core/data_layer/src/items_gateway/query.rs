//! Parsing of the Directus query surface: URL parameters (qs bracket syntax) and
//! the `SEARCH` body. Mirrors `utils/sanitize-query.js` of Directus 11.5:
//! `fields`/`sort` accept comma lists or arrays, `filter` accepts a JSON string
//! or an object, `limit` -1 means no limit, `meta=*` expands to total and filter
//! counts, `aggregate` values split on commas. `_ts` and unknown names are ignored.

use serde_json::{Map, Value};

use super::error::GatewayError;

/// Meta counters a request can ask for, in request order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MetaKind {
    /// `total_count`: rows in the collection.
    Total,
    /// `filter_count`: rows matching the filter.
    Filter,
}

/// A sanitized read query.
#[derive(Debug, Default)]
pub(crate) struct Query {
    /// Requested fields; `None` means `*`.
    pub(crate) fields: Option<Vec<String>>,
    /// Filter tree as sent by the caller.
    pub(crate) filter: Option<Value>,
    /// Sort keys with a descending flag.
    pub(crate) sort: Vec<(String, bool)>,
    /// Requested limit; `None` uses the default, `Some(-1)` disables it.
    pub(crate) limit: Option<f64>,
    /// Row offset.
    pub(crate) offset: Option<f64>,
    /// 1-based page, combined with the limit.
    pub(crate) page: Option<f64>,
    /// Requested meta counters.
    pub(crate) meta: Vec<MetaKind>,
    /// Aggregate operations with their fields.
    pub(crate) aggregate: Vec<(String, Vec<String>)>,
    /// `groupBy` fields.
    pub(crate) group: Vec<String>,
}

fn invalid(reason: &str) -> GatewayError {
    GatewayError::InvalidQuery(reason.to_owned())
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'+' => out.push(b' '),
            b'%' if index + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).ok();
                match hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                    Some(byte) => {
                        out.push(byte);
                        index += 2;
                    }
                    None => out.push(b'%'),
                }
            }
            byte => out.push(byte),
        }
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Split `a[b][0]` into `["a","b","0"]`; `a[]` yields an empty last segment.
fn key_path(key: &str) -> Vec<String> {
    let Some(open) = key.find('[') else {
        return vec![key.to_owned()];
    };
    let mut path = vec![key[..open].to_owned()];
    let mut rest = &key[open..];
    while let Some(stripped) = rest.strip_prefix('[') {
        let Some(close) = stripped.find(']') else {
            break;
        };
        path.push(stripped[..close].to_owned());
        rest = &stripped[close + 1..];
    }
    path
}

fn insert(target: &mut Map<String, Value>, path: &[String], value: String) {
    let Some((head, tail)) = path.split_first() else {
        return;
    };
    let head = if head.is_empty() {
        format!("{:010}", target.len())
    } else {
        head.clone()
    };
    if tail.is_empty() {
        match target.get_mut(&head) {
            // qs turns a repeated plain key into an array.
            Some(Value::String(existing)) => {
                let first = std::mem::take(existing);
                target.insert(
                    head,
                    Value::Object(Map::from_iter([
                        ("0000000000".to_owned(), Value::String(first)),
                        ("0000000001".to_owned(), Value::String(value)),
                    ])),
                );
            }
            Some(Value::Object(list)) => {
                list.insert(format!("{:010}", list.len()), Value::String(value));
            }
            _ => {
                target.insert(head, Value::String(value));
            }
        }
        return;
    }
    let slot = target
        .entry(head)
        .or_insert_with(|| Value::Object(Map::new()));
    if let Value::Object(inner) = slot {
        insert(inner, tail, value);
    }
}

/// Turn objects whose keys are all digits (from `[0]`/`[]` segments) into arrays.
fn arrayify(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let all_digits =
                !map.is_empty() && map.keys().all(|k| k.bytes().all(|b| b.is_ascii_digit()));
            if all_digits {
                let mut entries: Vec<(u64, Value)> = map
                    .into_iter()
                    .map(|(k, v)| (k.parse().unwrap_or(0), arrayify(v)))
                    .collect();
                entries.sort_by_key(|entry| entry.0);
                Value::Array(entries.into_iter().map(|e| e.1).collect())
            } else {
                Value::Object(map.into_iter().map(|(k, v)| (k, arrayify(v))).collect())
            }
        }
        other => other,
    }
}

/// Parse a raw URL query string into a JSON tree the way Express/qs would.
pub(crate) fn parse_qs(raw: &str) -> Value {
    let mut root = Map::new();
    for pair in raw.split('&').filter(|pair| !pair.is_empty()) {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        insert(
            &mut root,
            &key_path(&percent_decode(key)),
            percent_decode(value),
        );
    }
    arrayify(Value::Object(root))
}

fn string_list(value: &Value) -> Result<Vec<String>, GatewayError> {
    match value {
        Value::String(text) => Ok(text.split(',').map(|part| part.trim().to_owned()).collect()),
        Value::Array(items) => {
            let mut out = Vec::new();
            for item in items {
                out.extend(string_list(item)?);
            }
            Ok(out)
        }
        _ => Err(invalid("Expected a string or an array of strings")),
    }
}

fn number(value: &Value, name: &str) -> Result<f64, GatewayError> {
    let parsed = match value {
        Value::Number(n) => n.as_f64(),
        Value::String(text) => text
            .trim()
            .parse::<f64>()
            .ok()
            .or_else(|| text.trim().is_empty().then_some(0.0)),
        _ => None,
    };
    parsed
        .filter(|n| n.is_finite() && n.fract() == 0.0)
        .ok_or_else(|| GatewayError::InvalidQuery(format!("\"{name}\" has to be a valid integer")))
}

impl Query {
    /// Build a query from a decoded JSON tree (URL parameters or `SEARCH` body).
    ///
    /// # Errors
    /// [`GatewayError::InvalidQuery`] for malformed values, as Directus' validateQuery does.
    pub(crate) fn from_value(raw: &Value) -> Result<Self, GatewayError> {
        let empty = Map::new();
        let map = raw.as_object().unwrap_or(&empty);
        let mut query = Self::default();
        if let Some(value) = map.get("fields") {
            query.fields = Some(string_list(value)?);
        }
        if let Some(value) = map.get("filter") {
            query.filter = Some(match value {
                Value::String(text) => serde_json::from_str(text)
                    .map_err(|_| invalid("Invalid JSON for filter object"))?,
                other => other.clone(),
            });
        }
        if let Some(value) = map.get("sort") {
            query.sort = string_list(value)?
                .into_iter()
                .filter(|key| !key.is_empty())
                .map(|key| match key.strip_prefix('-') {
                    Some(name) => (name.to_owned(), true),
                    None => (key, false),
                })
                .collect();
        }
        if let Some(value) = map.get("limit") {
            query.limit = Some(number(value, "limit")?);
        }
        if let Some(value) = map.get("offset") {
            query.offset = Some(number(value, "offset")?);
        }
        if let Some(value) = map.get("page") {
            query.page = Some(number(value, "page")?);
        }
        if let Some(value) = map.get("meta") {
            for name in string_list(value)? {
                match name.as_str() {
                    "*" => query.meta.extend([MetaKind::Total, MetaKind::Filter]),
                    "total_count" => query.meta.push(MetaKind::Total),
                    "filter_count" => query.meta.push(MetaKind::Filter),
                    _ => {}
                }
            }
        }
        let group = map.get("groupBy").or_else(|| map.get("group"));
        if let Some(value) = group {
            query.group = string_list(value)?;
        }
        if let Some(value) = map.get("aggregate") {
            let parsed;
            let tree = match value {
                Value::String(text) => {
                    parsed = serde_json::from_str::<Value>(text).map_err(|_| {
                        invalid("Invalid value passed for aggregate query parameter")
                    })?;
                    &parsed
                }
                other => other,
            };
            let object = tree
                .as_object()
                .ok_or_else(|| invalid("\"aggregate\" has to be an object"))?;
            for (operation, fields) in object {
                query
                    .aggregate
                    .push((operation.clone(), string_list(fields)?));
            }
        }
        Ok(query)
    }
}
