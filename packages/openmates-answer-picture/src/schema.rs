//! The part of JSON Schema that the picture forms use: shorten a value to its form, and check it.
//!
//! Unknown keywords would pass silently, so a test holds the two shared files to the keywords read here.

use serde_json::{Map, Value};

/// Fields this short hold a year, a value or a verdict; cutting them would change the answer.
const NEVER_CUT_CHARS: usize = 16;

/// The needed fields of an object form.
pub(crate) fn required(form: &Value) -> impl Iterator<Item = &str> {
    form["required"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}

/// Drop unknown and empty fields and cut words that are a little too long; the rest is left for the check.
pub(crate) fn shorten(value: &Value, form: &Value) -> Value {
    match value {
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .filter(|(_, item)| !item.is_null() && item.as_str() != Some(""))
                .filter_map(|(name, item)| {
                    Some((name.clone(), shorten(item, form["properties"].get(name)?)))
                })
                .collect::<Map<_, _>>(),
        ),
        Value::Array(items) => items
            .iter()
            .map(|item| shorten(item, &form["items"]))
            .collect(),
        Value::String(text) => match size(form, "maxLength") {
            Some(limit) if limit > NEVER_CUT_CHARS && form.get("pattern").is_none() => {
                cut(text, limit).into()
            }
            _ => value.clone(),
        },
        _ => value.clone(),
    }
}

/// Cut a text at a word boundary so that it has at most `limit` letters, the ellipsis included.
pub(crate) fn cut(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_owned();
    }
    let head: String = text.chars().take(limit.saturating_sub(1)).collect();
    let words = head
        .rsplit_once(' ')
        .map_or(head.as_str(), |(words, _)| words);
    format!("{}…", words.trim_end_matches([' ', ',', ';', ':']))
}

/// Whether a value is valid for its form.
pub(crate) fn fits(value: &Value, form: &Value) -> bool {
    if let Some(only) = form.get("const") {
        return value == only;
    }
    if let Some(choices) = form["enum"].as_array() {
        return choices.contains(value);
    }
    match (form["type"].as_str(), value) {
        (Some("string"), Value::String(text)) => {
            within(text.chars().count(), form, "minLength", "maxLength")
                && form["pattern"]
                    .as_str()
                    .is_none_or(|pattern| matches_pattern(text, pattern))
        }
        (Some("number"), Value::Number(number)) => number.as_f64().is_some_and(|number| {
            form["minimum"].as_f64().is_none_or(|least| number >= least)
                && form["maximum"].as_f64().is_none_or(|most| number <= most)
        }),
        (Some("array"), Value::Array(items)) => {
            within(items.len(), form, "minItems", "maxItems")
                && items.iter().all(|item| fits(item, &form["items"]))
        }
        (Some("object"), Value::Object(fields)) => {
            required(form).all(|name| fields.contains_key(name))
                && fields.iter().all(|(name, item)| {
                    form["properties"]
                        .get(name)
                        .is_some_and(|field| fits(item, field))
                })
        }
        _ => false,
    }
}

fn size(form: &Value, name: &str) -> Option<usize> {
    form[name]
        .as_u64()
        .and_then(|value| usize::try_from(value).ok())
}

fn within(count: usize, form: &Value, least: &str, most: &str) -> bool {
    size(form, least).is_none_or(|least| count >= least)
        && size(form, most).is_none_or(|most| count <= most)
}

/// The two patterns of the forms, written out; any other pattern refuses.
fn matches_pattern(text: &str, pattern: &str) -> bool {
    match pattern {
        "^[^A-Za-z0-9<>&]+$" => {
            !text.is_empty()
                && !text.chars().any(|letter| {
                    letter.is_ascii_alphanumeric() || matches!(letter, '<' | '>' | '&')
                })
        }
        "^[a-z]{2,3}(-[A-Za-z]{2,4})?$" => {
            let (language, region) = text
                .split_once('-')
                .map_or((text, None), |(language, region)| (language, Some(region)));
            (2..=3).contains(&language.len())
                && language.bytes().all(|letter| letter.is_ascii_lowercase())
                && region.is_none_or(|region| {
                    (2..=4).contains(&region.len())
                        && region.bytes().all(|letter| letter.is_ascii_alphabetic())
                })
        }
        _ => false,
    }
}
