//! Replays the TypeScript Project decision outcomes (`web_projects_ts_vectors.json`) through `web_projects`.
use crate::web_projects::run_json;
use serde_json::{Value, json};

#[test]
fn web_privacy_only_snapshot_retains_original_turn_binding() {
    let source = serde_json::json!({
        "request_id": "request", "turn_id": "turn", "purpose": "send", "known_generation": "g"
    });
    let wire = run_json("projectPrivacyOnlySnapshot", &source.to_string()).expect("request");
    let frame: Value = serde_json::from_str(&wire).expect("frame");
    assert_eq!(frame["omit_project_directory"], true);
    for field in ["request_id", "turn_id", "purpose", "known_generation"] {
        assert_eq!(frame[field], source[field]);
    }
}

fn vectors() -> Value {
    serde_json::from_str(include_str!("web_projects_ts_vectors.json")).expect("vectors parse")
}

#[test]
fn every_op_equals_typescript() {
    let doc = vectors();
    let ops = doc["ops"].as_object().expect("ops");
    assert_eq!(ops.len(), 38, "vector file covers every op");
    for (op, cases) in ops {
        for case in cases.as_array().expect("cases") {
            let output = run_json(op, &case["input"].to_string()).unwrap_or_else(|e| panic!("{op} {}: {e}", case["name"]));
            let actual: Value = serde_json::from_str(&output).expect("output json");
            assert_eq!(actual, case["expected"], "{op}: {}", case["name"]);
        }
    }
}

#[test]
fn unknown_op_and_malformed_input_are_refused() {
    assert_eq!(run_json("projectNothing", "{}").unwrap_err(), "unknown_op:projectNothing");
    assert_eq!(run_json("projectWorkflowRemoteGate", "[]").unwrap_err(), "bad_input");
    assert!(run_json("projectWorkflowRemoteGate", "not json").is_err());
    assert!(run_json("projectWorkflowTarget", "{\"sources\":null,\"items\":[]}").is_err());
    assert!(run_json("projectAuthoringHistory", "{\"messages\":[null],\"anchorCreatedAt\":null}").is_err());
}

#[test]
fn prepared_inventory_requires_fresh_personal_metadata_and_the_admitted_activation() {
    let focus = json!({
        "active": true, "project_id": "project", "focus_id": "default",
        "activation_id": "activation", "team_id": null,
    });
    let matching = json!({
        "admitted": focus, "prepared": focus, "current": focus,
        "prepared_revision": "revision", "current_revision": "revision",
    });
    let matches = |input: &Value| {
        run_json("projectPreparedInventoryMatches", &input.to_string()).expect("decision succeeds")
    };
    assert_eq!(matches(&matching), "true");
    for (field, key, wrong_value) in [
        ("admitted", "activation_id", Value::Null),
        ("current", "activation_id", json!("replacement")),
        ("current", "project_id", json!("other-project")),
        ("current", "focus_id", json!("other-focus")),
        ("current", "active", json!(false)),
        ("prepared", "team_id", json!("team")),
    ] {
        let mut input = matching.clone();
        input[field][key] = wrong_value;
        assert_eq!(matches(&input), "false", "{field}.{key}");
    }
    let mut stale = matching;
    stale["current_revision"] = json!("new-revision");
    assert_eq!(matches(&stale), "false");
}
