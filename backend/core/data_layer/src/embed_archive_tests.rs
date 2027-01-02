//! Archive request validation: exact fields, scoped object key, digests and regions.

use super::validate;
use serde_json::json;

fn prepare_body(key: &str) -> serde_json::Value {
    json!({"row_id": "r1", "embed_id": "e1", "version_number": 3,
        "source_checksum": "a".repeat(64), "archive_object_key": key})
}

#[test]
fn rejects_unscoped_prepare_key() {
    assert!(validate("archive-prepare", &prepare_body("embed-versions/x/3/y.json")).is_err());
}

#[test]
fn accepts_scoped_prepare_key() {
    let key = format!("embed-versions/{}/3/{}.json", crate::embed_version_revisions::sha_hex("e1"), "a".repeat(64));
    assert!(validate("archive-prepare", &prepare_body(&key)).is_ok());
}

#[test]
fn retire_takes_no_checksum_and_copy_needs_regions() {
    let retire = json!({"row_id": "r1", "embed_id": "e1", "version_number": 3, "archive_object_key": "k"});
    assert!(validate("archive-retire", &retire).is_ok());
    let mut copy = prepare_body("k");
    assert!(validate("archive-copy", &copy).is_err());
    copy["archive_regions"] = json!(["eu"]);
    assert!(validate("archive-copy", &copy).is_ok());
}

#[test]
fn rejects_extra_fields_and_bad_digest() {
    let mut body = json!({"row_id": "r", "embed_id": "e", "version_number": 1, "source_checksum": "ABC"});
    assert!(validate("archive-activate", &body).is_err());
    body["source_checksum"] = json!("b".repeat(64));
    body["extra"] = json!(1);
    assert!(validate("archive-prune", &body).is_err());
}
