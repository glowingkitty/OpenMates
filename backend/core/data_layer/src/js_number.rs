//! JavaScript number text for JSON digests.
//!
//! The Directus extensions hash `JSON.stringify` output, which prints every number with
//! ECMAScript `Number::toString` (after `JSON.parse` turned it into a double). serde_json
//! prints floats in its own form (`3.0`, `1e21`, `-0.0`), so a digest built from serde text
//! would differ for any non-integer-typed number. `js_number_text` reproduces the JS form.

use serde_json::Number;

/// Formats a JSON number exactly as JavaScript `JSON.stringify` would after `JSON.parse`.
///
/// Integers beyond 2^53 are rounded to the nearest double first, as `JSON.parse` does.
/// Non-finite values cannot occur in a `serde_json::Number`; `null` is returned for them
/// anyway, matching `JSON.stringify(Infinity)`.
pub(crate) fn js_number_text(number: &Number) -> String {
    // Without serde_json's arbitrary_precision feature every Number converts to f64.
    let Some(value) = number.as_f64() else {
        return "null".to_owned();
    };
    js_double_text(value)
}

/// ECMAScript `Number::toString(10)` for one double (spec 6.1.6.1.20).
pub(crate) fn js_double_text(value: f64) -> String {
    if !value.is_finite() {
        return "null".to_owned();
    }
    if value == 0.0 {
        // Both +0 and -0 print as "0".
        return "0".to_owned();
    }
    // `{:e}` gives the shortest round-trip digits, e.g. "-1.7e9", "1e21", "1e-7".
    let scientific = format!("{:e}", value.abs());
    let (mantissa, exponent) = scientific
        .split_once('e')
        .expect("LowerExp output of a finite f64 always contains an exponent");
    let exponent: i32 = exponent
        .parse()
        .expect("LowerExp exponent is a decimal integer");
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exponent + 1;
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let sign = if n - 1 < 0 { '-' } else { '+' };
        let tail = if k == 1 {
            String::new()
        } else {
            format!(".{}", &digits[1..])
        };
        format!("{}{tail}e{sign}{}", &digits[..1], (n - 1).abs())
    };
    if value < 0.0 {
        format!("-{body}")
    } else {
        body
    }
}

#[cfg(test)]
#[path = "js_number_tests.rs"]
mod js_number_tests;
