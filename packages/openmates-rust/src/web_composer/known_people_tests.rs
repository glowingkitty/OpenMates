//! Well-known people stay readable, private people stay marked, in English and German:
//! the cases of `known_people_cases.json`, which the TypeScript twin runs too.
use super::known_people::MAX_WORDS;
use super::web_pii::merge_matches_json;
use serde_json::{Value, json};

fn cases() -> Vec<Value> {
    serde_json::from_str(include_str!("known_people_cases.json")).expect("cases parse")
}

fn strings(case: &Value, key: &str) -> Vec<String> {
    let items = case[key].as_array().cloned().unwrap_or_default();
    items
        .iter()
        .map(|s| s.as_str().expect("string").to_string())
        .collect()
}

/// The values that stay marked, in text order.
fn marked(case: &Value, options: Value) -> Vec<String> {
    let text = case["text"].as_str().expect("text");
    let units: Vec<u16> = text.encode_utf16().collect();
    let entities: Vec<Value> = case["found"]
        .as_array()
        .expect("found")
        .iter()
        .map(|f| {
            let original = f[1].as_str().expect("value");
            let start = text[..text.find(original).expect("value is in the text")]
                .encode_utf16()
                .count();
            json!({"label": f[0], "original": original, "start": start,
                "end": start + original.encode_utf16().count(), "confidence": 0.99})
        })
        .collect();
    let input = json!({"text": text, "entities": entities, "options": options, "nonce": "aaaaaaaabbbbcccc"});
    let got: Vec<Value> =
        serde_json::from_str(&merge_matches_json(&input.to_string()).expect("merge"))
            .expect("matches");
    got.iter()
        .map(|m| {
            let at = |key: &str| m[key].as_u64().expect("offset") as usize;
            String::from_utf16_lossy(&units[at("startIndex")..at("endIndex")])
        })
        .collect()
}

#[test]
fn well_known_people_stay_readable_and_private_people_stay_marked() {
    for case in cases() {
        let mut want = strings(&case, "marked");
        want.extend(strings(&case, "besides"));
        // `saved`: the person's own entries from their privacy settings.
        let saved: Vec<Value> = strings(&case, "saved")
            .iter()
            .map(|text| json!({"id": "own", "textToHide": text, "replaceWith": "[OWN]"}))
            .collect();
        let options = json!({"knownPeopleStayVisible": true, "personalDataEntries": saved});
        let mut got = marked(&case, options);
        want.sort();
        got.sort();
        assert_eq!(got, want, "{}", case["text"]);
    }
}

#[test]
fn every_name_stays_marked_when_the_caller_does_not_ask() {
    for case in cases() {
        let got = marked(&case, json!({}));
        for found in case["found"].as_array().expect("found") {
            if matches!(found[0].as_str(), Some("GIVEN_NAME" | "SURNAME")) {
                assert!(got.iter().any(|m| found[1] == *m), "{}", case["text"]);
            }
        }
    }
}

#[test]
fn a_kept_or_switched_off_phone_number_still_points_to_a_private_person() {
    let case = json!({"text": "Albert Einstein, 0151 23456789",
        "found": [["GIVEN_NAME", "Albert"], ["SURNAME", "Einstein"]]});
    let options = json!({"knownPeopleStayVisible": true, "disabledCategories": ["phone_numbers"]});
    assert_eq!(marked(&case, options), ["Albert", "Einstein"]);
}

#[test]
fn the_list_is_clean() {
    let names: Vec<&str> = include_str!("known_people.txt").lines().collect();
    assert!(names.len() > 2000);
    assert!(names.is_sorted() && names.windows(2).all(|w| w[0] != w[1]));
    for name in &names {
        assert_eq!(*name, name.to_lowercase());
        assert!(
            !name.trim().is_empty() && name.split(' ').count() <= MAX_WORDS,
            "{name}"
        );
    }
    for private in [
        "müller",
        "sabine koch",
        "thomas müller",
        "john smith",
        "paul walker",
    ] {
        assert!(!names.contains(&private), "{private}");
    }
}
