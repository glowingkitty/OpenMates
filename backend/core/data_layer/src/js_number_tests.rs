//! Vectors for `js_number_text`; expected strings are what Node's `JSON.stringify` prints.

use super::*;
use serde_json::json;

fn text(value: serde_json::Value) -> String {
    match value {
        serde_json::Value::Number(number) => js_number_text(&number),
        other => panic!("not a number: {other}"),
    }
}

#[test]
fn prints_numbers_like_json_stringify() {
    let cases = [
        (json!(0), "0"),
        (json!(-0.0), "0"),
        (json!(7), "7"),
        (json!(-42), "-42"),
        (json!(3.0), "3"),
        (json!(1_700_000_000.0), "1700000000"),
        (json!(1.5), "1.5"),
        (json!(-0.25), "-0.25"),
        (json!(0.1), "0.1"),
        (json!(1e21), "1e+21"),
        (json!(1e20), "100000000000000000000"),
        (json!(1.2345e21), "1.2345e+21"),
        (json!(1e-7), "1e-7"),
        (json!(1.5e-7), "1.5e-7"),
        (json!(0.000001), "0.000001"),
        (json!(123456.789), "123456.789"),
        (json!(9_007_199_254_740_993_u64), "9007199254740992"),
        (
            json!(12_345_678_901_234_567_890_u64),
            "12345678901234567000",
        ),
        (json!(f64::MAX), "1.7976931348623157e+308"),
        (json!(5e-324), "5e-324"),
    ];
    for (value, expected) in cases {
        assert_eq!(text(value.clone()), expected, "for {value}");
    }
}

#[test]
fn normalizes_nested_number_tokens_like_json_parse_and_stringify() {
    let text = r#"{"b": 1.0, "a": {"n": [2.50, -0.0, 1e2, 7]}, "s": "1.0 \" 3.0"}"#;
    assert_eq!(
        js_normalize_number_tokens(text),
        r#"{"b": 1, "a": {"n": [2.5, 0, 100, 7]}, "s": "1.0 \" 3.0"}"#
    );
}

#[test]
fn leaves_documents_without_changed_numbers_borrowed() {
    let text = r#"{"count": 3, "label": "4.0"}"#;
    assert!(matches!(js_normalize_number_tokens(text), Cow::Borrowed(_)));
}
