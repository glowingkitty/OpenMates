//! Request validation of `legacy-embed-write`: ported shape cases of `writeLegacyEmbed` in operations.test.js.

use serde_json::{Value, json};

use super::legacy_write_request;
use crate::embed_version_revisions::sha_hex;

const ACTOR: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

fn base() -> Value {
    json!({"embed_id": "cas-invalid", "actor_user_hash": ACTOR,
        "payload": {"embed_id": "cas-invalid", "hashed_user_id": ACTOR, "encrypted_content": "sealed"}})
}

fn code(body: &Value) -> (u16, &'static str) {
    match legacy_write_request(body, &sha_hex) {
        Ok(_) => (200, "ok"),
        Err((status, code)) => (status.as_u16(), code),
    }
}

#[test]
fn accepts_a_plain_head_write() {
    assert_eq!(code(&base()), (200, "ok"));
}

#[test]
fn rejects_unknown_fields_and_missing_required_fields() {
    let mut body = base();
    body["extra"] = json!(1);
    assert_eq!(code(&body), (400, "invalid_request"));
    let mut body = base();
    body["payload"]["unknown"] = json!(1);
    assert_eq!(code(&body), (400, "invalid_request"));
    let mut body = base();
    body["payload"]
        .as_object_mut()
        .unwrap()
        .remove("hashed_user_id");
    assert_eq!(code(&body), (400, "invalid_request"));
}

#[test]
fn rejects_mismatched_embed_id_and_bad_actor() {
    let mut body = base();
    body["payload"]["embed_id"] = json!("other");
    assert_eq!(code(&body), (400, "invalid_embed_id"));
    let mut body = base();
    body["actor_user_hash"] = json!("short");
    assert_eq!(code(&body), (400, "invalid_actor"));
}

#[test]
fn rejects_invalid_canonical_preconditions() {
    let digest = "a".repeat(64);
    for precondition in [
        json!(null),
        json!({}),
        json!({"version": null, "ciphertext_sha256": digest}),
        json!({"version": 1, "ciphertext_sha256": null}),
        json!({"version": "1", "ciphertext_sha256": digest}),
        json!({"version": true, "ciphertext_sha256": digest}),
        json!({"version": 0, "ciphertext_sha256": digest}),
        json!({"version": 1, "ciphertext_sha256": "bad"}),
        json!({"version": 9007199254740992_u64, "ciphertext_sha256": digest}),
    ] {
        let mut body = base();
        body["canonical_precondition"] = precondition;
        assert_eq!(code(&body).0, 400);
    }
    let mut body = base();
    body["canonical_precondition"] = json!({"version": null, "ciphertext_sha256": null});
    assert_eq!(code(&body), (200, "ok"));
    body["canonical_precondition"] = json!({"version": 3, "ciphertext_sha256": "a".repeat(64)});
    assert_eq!(code(&body), (200, "ok"));
}

#[test]
fn rejects_coerced_logical_versions() {
    for version in [
        json!(true),
        json!("1"),
        json!(0),
        json!(-1),
        json!(1.5),
        json!(9007199254740992_u64),
    ] {
        let mut body = base();
        body["payload"]["version_number"] = version;
        assert_eq!(code(&body).0, 400);
    }
    let mut body = base();
    body["payload"]["version_number"] = json!(null);
    assert_eq!(code(&body), (200, "ok"));
}

#[test]
fn authored_binding_must_be_exact() {
    let good = json!({"task_identity": "b".repeat(64), "embed_id": "cas-invalid",
        "output_version": 1, "content_commitment": "c".repeat(64)});
    let mut body = base();
    body["authored_asset_binding"] = good.clone();
    assert_eq!(code(&body), (200, "ok"));
    for patch in [
        json!({"output_version": null}),
        json!({"output_version": "1"}),
        json!({"content_commitment": "not-a-digest"}),
        json!({"task_identity": "not-a-digest"}),
        json!({"embed_id": "wrong-embed"}),
        json!({"unknown_field": true}),
    ] {
        let mut binding = good.clone();
        for (key, value) in patch.as_object().unwrap() {
            binding[key] = value.clone();
        }
        let mut body = base();
        body["authored_asset_binding"] = binding;
        assert_eq!(code(&body).0, 400);
    }
}

#[test]
fn server_owned_refresh_needs_known_kind_and_version_two_or_more() {
    let mut body = base();
    body["server_owned_refresh"] = json!({"link_kind": "application", "version_number": 2});
    assert_eq!(code(&body), (200, "ok"));
    for refresh in [
        json!({"link_kind": "file", "version_number": 2}),
        json!({"link_kind": "application", "version_number": 1}),
    ] {
        body["server_owned_refresh"] = refresh;
        assert_eq!(code(&body), (400, "invalid_server_owned_refresh"));
    }
    body["server_owned_refresh"] = json!(null);
    assert_eq!(code(&body), (400, "invalid_request"));
}

#[test]
fn enrichment_requires_provenance_digest_and_no_bundle() {
    let mut body = base();
    body["payload"] =
        json!({"embed_id": "cas-invalid", "hashed_user_id": ACTOR, "content_hash": "d".repeat(64)});
    body["canonical_metadata_enrichment"] =
        json!({"expected_version": 1, "expected_ciphertext_sha256": "e".repeat(64)});
    assert_eq!(code(&body), (200, "ok"));
    body["payload"]["content_hash"] = json!("nope");
    assert_eq!(code(&body), (400, "invalid_enrichment_metadata"));
    body["payload"] = json!({"embed_id": "cas-invalid", "hashed_user_id": ACTOR});
    assert_eq!(code(&body), (400, "invalid_enrichment_metadata"));
    body["canonical_metadata_enrichment"]["expected_version"] = json!(0);
    assert_eq!(code(&body), (400, "invalid_enrichment_version"));
}

fn bundle_body() -> Value {
    let embed = "11111111-1111-4111-8111-111111111111";
    let wrapper = |kind: &str, chat: Value| {
        json!({"hashed_embed_id": sha_hex(embed), "hashed_user_id": ACTOR, "hashed_chat_id": chat,
            "key_type": kind, "encrypted_embed_key": "wrapped", "created_at": 1})
    };
    json!({"embed_id": embed, "actor_user_hash": ACTOR,
        "payload": {"embed_id": embed, "hashed_user_id": ACTOR, "hashed_chat_id": sha_hex("chat-1"),
            "hashed_message_id": sha_hex("msg-1"), "encrypted_content": "sealed", "encrypted_type": "typed"},
        "bundle_context": {"chat_id": "chat-1", "message_id": "msg-1", "hashed_team_id": null,
            "allow_new_personal_chat": true,
            "key_wrappers": [wrapper("master", Value::Null), wrapper("chat", json!(sha_hex("chat-1")))]}})
}

#[test]
fn bundle_context_binds_identity_and_both_wrappers() {
    assert_eq!(code(&bundle_body()), (200, "ok"));
    let mut body = bundle_body();
    body["payload"]["hashed_chat_id"] = json!(sha_hex("other"));
    assert_eq!(code(&body), (400, "bundle_identity_mismatch"));
    let mut body = bundle_body();
    body["bundle_context"]["key_wrappers"]
        .as_array_mut()
        .unwrap()
        .pop();
    assert_eq!(code(&body), (400, "bundle_wrappers_missing"));
    let mut body = bundle_body();
    body["bundle_context"]["key_wrappers"][1]["hashed_chat_id"] = json!(sha_hex("other"));
    assert_eq!(code(&body), (400, "bundle_wrapper_scope_mismatch"));
    let mut body = bundle_body();
    body["bundle_context"]["key_wrappers"][1] = body["bundle_context"]["key_wrappers"][0].clone();
    assert_eq!(code(&body), (400, "bundle_wrapper_scope_mismatch"));
}

#[test]
fn vault_ciphertext_and_bad_catalog_context_are_refused() {
    let mut body = base();
    body["payload"]["encrypted_content"] = json!("vault:v1:abc");
    assert_eq!(code(&body), (400, "invalid_ciphertext"));
    let mut body = base();
    body["payload"]["app_id"] = json!("images");
    assert_eq!(code(&body), (400, "invalid_catalog_context"));
    body["payload"]["skill_id"] = json!("generated-image");
    body["payload"]["root_embed_id"] = json!("cas-invalid");
    assert_eq!(code(&body), (200, "ok"));
    body["payload"]["root_embed_id"] = json!("elsewhere");
    assert_eq!(code(&body), (400, "invalid_catalog_context"));
}
