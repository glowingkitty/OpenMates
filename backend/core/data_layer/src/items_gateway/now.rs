//! `$NOW` and `$NOW(+/-N unit)` filter values. Directus' `parseFilter`
//! (`@directus/utils`) replaces them with the current time (optionally shifted by
//! `adjustDate`) before the SQL is built; here the same instant is computed by
//! Postgres at millisecond precision, matching a JS `Date`. Only fixed units are
//! accepted, so the interpolated interval can never carry request text.

use super::error::GatewayError;

pub(super) const CURRENT: &str = "date_trunc('milliseconds', clock_timestamp())";

/// SQL expression for a `$NOW` filter value, or `None` when `text` is another value.
///
/// # Errors
/// [`GatewayError::InvalidQuery`] for an adjustment that is not `[+-]N unit`.
pub(crate) fn expression(text: &str) -> Result<Option<String>, GatewayError> {
    if text == "$NOW" {
        return Ok(Some(CURRENT.to_owned()));
    }
    let Some(inner) = text
        .strip_prefix("$NOW(")
        .and_then(|rest| rest.strip_suffix(')'))
    else {
        return Ok(None);
    };
    let bad = || GatewayError::InvalidQuery(format!("Invalid $NOW adjustment \"{inner}\""));
    let trimmed = inner.trim();
    let (sign, rest) = match trimmed.chars().next() {
        Some('-') => ('-', &trimmed[1..]),
        Some('+') => ('+', &trimmed[1..]),
        _ => ('+', trimmed),
    };
    let rest = rest.trim_start();
    let digits_end = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    let amount: u32 = rest[..digits_end].parse().map_err(|_| bad())?;
    let unit = rest[digits_end..].trim().trim_end_matches('s');
    let sql_unit = match unit {
        "year" | "month" | "week" | "day" | "hour" | "minute" | "second" => unit,
        _ => return Err(bad()),
    };
    Ok(Some(format!(
        "({CURRENT} {sign} interval '{amount} {sql_unit}')"
    )))
}
