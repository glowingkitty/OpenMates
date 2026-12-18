//! Row serialization that reproduces Directus 11.5 JSON on Postgres byte for byte.
//!
//! Rules verified against the Directus 11.5.1 image (`@directus/api/dist`):
//! - `services/payload.js` `processValues('read')`: `special` handlers run in the
//!   configured order, only for selected columns, before date processing.
//!   `hash` returns the stored value; `conceal` returns `"**********"` for truthy
//!   values and `null` otherwise; `cast-boolean` maps true/1/'1' to true, false/0/'0'
//!   to false, null/'' to null and leaves other values; `cast-json` parses strings
//!   with `parseJSON` and keeps the string when parsing fails; `cast-csv` splits
//!   strings on `,` (empty string gives `[]`) and keeps arrays.
//! - `processDates('read')`: `timestamp` (timestamptz) is `Date.toISOString()`
//!   (`YYYY-MM-DDTHH:MM:SS.mmmZ`, milliseconds truncated); `dateTime` and `date` use
//!   the process-local time and drop fractions (`YYYY-MM-DDTHH:MM:SS`, `YYYY-MM-DD`);
//!   the dev CMS runs in UTC, which this module assumes.
//! - pg driver types (no `setTypeParser` in Directus): int2/int4 and float4/float8
//!   are JSON numbers, int8 and numeric stay strings, bool is a boolean, json/jsonb are
//!   parsed then `JSON.stringify`-ed (JS number formatting, JS key order with integer
//!   keys first, duplicate keys last-wins), arrays become JSON arrays.
//! - `run-ast`/`get-db-query.js`: columns come back in selected order, `*` expands to
//!   the schema field order (attnum order here), and no ORDER BY is added when the
//!   request has no `sort`.
//!   Unverified: `directus_users` system field specials (see catalog.rs), `time`
//!   columns (read as text), bytea (read as text), `char(n)` padding, aggregate key order.

use sqlx::{Row, postgres::PgRow};

use super::{
    catalog::{Kind, Special},
    error::GatewayError,
};

/// SQL projection that makes Postgres hand the value over as text in a form Rust can finish.
pub(crate) fn projection(kind: Kind, column: &str) -> String {
    match kind {
        Kind::Timestamp => {
            format!("to_char({column} AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')")
        }
        Kind::DateTime => format!("to_char({column}, 'YYYY-MM-DD\"T\"HH24:MI:SS')"),
        Kind::Date => format!("to_char({column}, 'YYYY-MM-DD')"),
        Kind::Array => format!("to_jsonb({column})::text"),
        _ => format!("{column}::text"),
    }
}

/// One output cell: where it lands in the JSON row and how to encode it.
pub(crate) struct OutCol {
    /// Response key (field name or aggregate alias).
    pub(crate) key: String,
    /// Aggregate operation when the cell nests as `{op: {field: value}}`.
    pub(crate) nest: Option<String>,
    /// Type family of the value.
    pub(crate) kind: Kind,
    /// Special handlers applied to the value.
    pub(crate) specials: Vec<Special>,
}

/// Encode one result row; every selected expression is text (or NULL).
///
/// # Errors
/// [`GatewayError::Internal`] when a cell cannot be read as text.
pub(crate) fn encode_row(cols: &[OutCol], row: &PgRow) -> Result<String, GatewayError> {
    let mut plain: Vec<(&str, String)> = Vec::new();
    let mut nested: Vec<(&str, Vec<(&str, String)>)> = Vec::new();
    for (index, col) in cols.iter().enumerate() {
        let text: Option<String> = row.try_get(index).map_err(|_| GatewayError::Internal)?;
        let fragment = encode(col.kind, &col.specials, text);
        match &col.nest {
            None => plain.push((&col.key, fragment)),
            Some(op) => match nested.iter_mut().find(|(name, _)| name == op) {
                Some((_, inner)) => inner.push((&col.key, fragment)),
                None => nested.push((op, vec![(&col.key, fragment)])),
            },
        }
    }
    let mut out = String::from("{");
    let mut first = true;
    for (key, fragment) in &plain {
        push_member(&mut out, &mut first, key, fragment);
    }
    for (op, inner) in &nested {
        let mut body = String::from("{");
        let mut inner_first = true;
        for (key, fragment) in inner {
            push_member(&mut body, &mut inner_first, key, fragment);
        }
        body.push('}');
        push_member(&mut out, &mut first, op, &body);
    }
    out.push('}');
    Ok(out)
}

fn push_member(out: &mut String, first: &mut bool, key: &str, fragment: &str) {
    if !*first {
        out.push(',');
    }
    *first = false;
    out.push_str(&json_string(key));
    out.push(':');
    out.push_str(fragment);
}

/// JSON string literal identical to `JSON.stringify(string)`.
pub(crate) fn json_string(value: &str) -> String {
    // serde_json escapes the same set as JS (quote, backslash, \b \f \n \r \t, other
    // controls as lowercase \u00xx) and leaves everything else literal.
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_owned())
}

/// Format an f64 the way `JSON.stringify` prints a JS number (non-finite gives `null`).
pub(crate) fn js_number(value: f64) -> String {
    if !value.is_finite() {
        return "null".to_owned();
    }
    if value == 0.0 {
        return "0".to_owned();
    }
    let abs = value.abs();
    if (1e-6..1e21).contains(&abs) {
        return format!("{value}");
    }
    let formatted = format!("{value:e}");
    match formatted.split_once('e') {
        Some((mantissa, exponent)) if !exponent.starts_with('-') => {
            format!("{mantissa}e+{exponent}")
        }
        _ => formatted,
    }
}

/// Turn a database text cell into the JSON fragment Directus would emit.
pub(crate) fn encode(kind: Kind, specials: &[Special], text: Option<String>) -> String {
    let mut fragment = match text {
        None => "null".to_owned(),
        Some(text) => match kind {
            Kind::Int => text,
            Kind::Float => text
                .parse::<f64>()
                .map_or_else(|_| "null".to_owned(), js_number),
            Kind::Bool => if text == "true" { "true" } else { "false" }.to_owned(),
            Kind::Json | Kind::Array => {
                reserialize_json(&text).unwrap_or_else(|| json_string(&text))
            }
            _ => json_string(&text),
        },
    };
    for special in specials {
        fragment = apply_special(*special, fragment);
    }
    fragment
}

fn apply_special(special: Special, fragment: String) -> String {
    match special {
        // Write-only specials never change what a read returns.
        Special::Hash
        | Special::Uuid
        | Special::DateCreated
        | Special::DateUpdated
        | Special::Accountability => fragment,
        Special::Conceal => match fragment.as_str() {
            "null" | "\"\"" | "0" | "false" => "null".to_owned(),
            _ => "\"**********\"".to_owned(),
        },
        Special::CastBoolean => match fragment.as_str() {
            "true" | "1" | "\"1\"" => "true".to_owned(),
            "false" | "0" | "\"0\"" => "false".to_owned(),
            "null" | "\"\"" => "null".to_owned(),
            _ => fragment,
        },
        Special::CastJson => decode_js_string(&fragment)
            .and_then(|text| reserialize_json(&text))
            .unwrap_or(fragment),
        Special::CastCsv => match decode_js_string(&fragment) {
            Some(text) if text.is_empty() => "[]".to_owned(),
            Some(text) => {
                let parts: Vec<String> = text.split(',').map(json_string).collect();
                format!("[{}]", parts.join(","))
            }
            None => fragment,
        },
    }
}

fn decode_js_string(fragment: &str) -> Option<String> {
    if fragment.starts_with('"') {
        serde_json::from_str::<String>(fragment).ok()
    } else {
        None
    }
}

enum Node {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Node>),
    Obj(Vec<(String, Node)>),
}

struct Parser<'a> {
    bytes: &'a [u8],
    text: &'a str,
    pos: usize,
}

const MAX_DEPTH: usize = 128;

impl Parser<'_> {
    fn skip(&mut self) {
        while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_whitespace() {
            self.pos += 1;
        }
    }

    fn expect(&mut self, byte: u8) -> Option<()> {
        self.skip();
        (self.bytes.get(self.pos) == Some(&byte)).then(|| self.pos += 1)
    }

    fn string(&mut self) -> Option<String> {
        self.skip();
        let start = self.pos;
        if self.bytes.get(start) != Some(&b'"') {
            return None;
        }
        self.pos += 1;
        while let Some(&byte) = self.bytes.get(self.pos) {
            self.pos += 1;
            match byte {
                b'\\' => self.pos += 1,
                b'"' => return serde_json::from_str(self.text.get(start..self.pos)?).ok(),
                _ => {}
            }
        }
        None
    }

    fn value(&mut self, depth: usize) -> Option<Node> {
        if depth > MAX_DEPTH {
            return None;
        }
        self.skip();
        match *self.bytes.get(self.pos)? {
            b'{' => {
                self.pos += 1;
                let mut members = Vec::new();
                self.skip();
                if self.bytes.get(self.pos) == Some(&b'}') {
                    self.pos += 1;
                    return Some(Node::Obj(members));
                }
                loop {
                    let key = self.string()?;
                    self.expect(b':')?;
                    members.push((key, self.value(depth + 1)?));
                    self.skip();
                    match self.bytes.get(self.pos)? {
                        b',' => self.pos += 1,
                        b'}' => {
                            self.pos += 1;
                            return Some(Node::Obj(members));
                        }
                        _ => return None,
                    }
                }
            }
            b'[' => {
                self.pos += 1;
                let mut items = Vec::new();
                self.skip();
                if self.bytes.get(self.pos) == Some(&b']') {
                    self.pos += 1;
                    return Some(Node::Arr(items));
                }
                loop {
                    items.push(self.value(depth + 1)?);
                    self.skip();
                    match self.bytes.get(self.pos)? {
                        b',' => self.pos += 1,
                        b']' => {
                            self.pos += 1;
                            return Some(Node::Arr(items));
                        }
                        _ => return None,
                    }
                }
            }
            b'"' => self.string().map(Node::Str),
            b't' if self.bytes[self.pos..].starts_with(b"true") => {
                self.pos += 4;
                Some(Node::Bool(true))
            }
            b'f' if self.bytes[self.pos..].starts_with(b"false") => {
                self.pos += 5;
                Some(Node::Bool(false))
            }
            b'n' if self.bytes[self.pos..].starts_with(b"null") => {
                self.pos += 4;
                Some(Node::Null)
            }
            _ => {
                let start = self.pos;
                while self
                    .bytes
                    .get(self.pos)
                    .is_some_and(|b| matches!(b, b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9'))
                {
                    self.pos += 1;
                }
                self.text.get(start..self.pos)?.parse().ok().map(Node::Num)
            }
        }
    }
}

/// Canonical JS array index (`"0"`, `"17"`; no leading zeros, below 2^32 - 1).
fn array_index(key: &str) -> Option<u64> {
    if key.is_empty()
        || (key.len() > 1 && key.starts_with('0'))
        || !key.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    key.parse::<u64>()
        .ok()
        .filter(|index| *index < u64::from(u32::MAX))
}

fn write_node(node: &Node, out: &mut String) {
    match node {
        Node::Null => out.push_str("null"),
        Node::Bool(value) => out.push_str(if *value { "true" } else { "false" }),
        Node::Num(value) => out.push_str(&js_number(*value)),
        Node::Str(value) => out.push_str(&json_string(value)),
        Node::Arr(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_node(item, out);
            }
            out.push(']');
        }
        Node::Obj(members) => {
            // JS objects keep one slot per key (last value wins, first position stays)
            // and enumerate integer-like keys first in ascending order.
            let mut unique: Vec<(&str, &Node)> = Vec::new();
            for (key, value) in members {
                match unique.iter_mut().find(|(existing, _)| existing == key) {
                    Some(slot) => slot.1 = value,
                    None => unique.push((key, value)),
                }
            }
            let mut indexed: Vec<(u64, &str, &Node)> = unique
                .iter()
                .filter_map(|(key, value)| array_index(key).map(|index| (index, *key, *value)))
                .collect();
            indexed.sort_by_key(|entry| entry.0);
            out.push('{');
            let mut first = true;
            let ordered = indexed.iter().map(|(_, key, value)| (*key, *value)).chain(
                unique
                    .iter()
                    .filter(|(key, _)| array_index(key).is_none())
                    .copied(),
            );
            for (key, value) in ordered {
                if !first {
                    out.push(',');
                }
                first = false;
                out.push_str(&json_string(key));
                out.push(':');
                write_node(value, out);
            }
            out.push('}');
        }
    }
}

/// Parse JSON text and write it back like `JSON.stringify(JSON.parse(text))`.
/// Returns `None` for text that is not valid JSON.
pub(crate) fn reserialize_json(text: &str) -> Option<String> {
    let mut parser = Parser {
        bytes: text.as_bytes(),
        text,
        pos: 0,
    };
    let node = parser.value(0)?;
    parser.skip();
    if parser.pos != parser.bytes.len() {
        return None;
    }
    let mut out = String::with_capacity(text.len());
    write_node(&node, &mut out);
    Some(out)
}
