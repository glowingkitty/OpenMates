//! Request validation for `legacy-embed-write`, the port of the input checks of
//! `writeLegacyEmbed` in the former embed-version-transaction extension (`operations.js`).
//! Same checks, same order, same error codes; ciphertext strings are passed on byte for
//! byte. Integers are normalized to JSON integers because the SQL function casts them.
//! Every database-dependent check runs in `openmates_write_legacy_embed` (migration 0109).

use serde_json::{Map, Value, json};

use crate::embed_revision_request::{Check, bad, exact, hex, is_hex64, safe_int, text};

const MAX_CIPHERTEXT_BYTES: usize = 4 * 1024 * 1024;
const MAX_SAFE_JS: f64 = 9_007_199_254_740_991.0;
const MAX_VERSION: i64 = 2_147_483_647;

const LEGACY_EMBED_FIELDS: [&str; 28] = [
    "embed_id",
    "hashed_chat_id",
    "hashed_message_id",
    "hashed_task_id",
    "encrypted_type",
    "status",
    "hashed_user_id",
    "app_id",
    "skill_id",
    "hashed_team_id",
    "workspace_origin",
    "root_embed_id",
    "is_private",
    "is_shared",
    "shared_with_users",
    "embed_ids",
    "encrypted_content",
    "encrypted_text_preview",
    "parent_embed_id",
    "version_number",
    "encrypted_diff",
    "file_path",
    "content_hash",
    "created_at",
    "updated_at",
    "encryption_mode",
    "vault_key_id",
    "s3_file_keys",
];
const BOOLEAN_FIELDS: [&str; 2] = ["is_private", "is_shared"];
const INTEGER_FIELDS: [&str; 3] = ["version_number", "created_at", "updated_at"];
const JSON_FIELDS: [&str; 3] = ["shared_with_users", "embed_ids", "s3_file_keys"];
const ENRICHMENT_FIELDS: [&str; 3] = ["hashed_task_id", "file_path", "content_hash"];

/// The normalized request handed to the SQL function; `None` binds SQL NULL ("not supplied").
pub(crate) struct LegacyWrite {
    pub embed: String,
    pub actor: String,
    pub payload: Value,
    pub bundle: Option<Value>,
    pub enrichment: Option<Value>,
    pub precondition: Option<Value>,
    pub binding: Option<Value>,
    pub refresh: Option<Value>,
}

/// A JSON number that is an integer below 2^53 (`Number.isSafeInteger` of the parsed value).
fn integral(value: &Value) -> Option<i64> {
    let number = value.as_f64()?;
    (number.fract() == 0.0 && number.abs() <= MAX_SAFE_JS).then_some(number as i64)
}

/// `logicalEmbedVersion(value, 400)`: null is version 1, otherwise 1..=2147483647.
fn logical(value: Option<&Value>) -> Check<i64> {
    match value {
        None | Some(Value::Null) => Ok(1),
        Some(number) => integral(number)
            .filter(|version| (1..=MAX_VERSION).contains(version))
            .ok_or_else(|| bad("invalid_canonical_embed_version")),
    }
}

fn is_str(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::String(_)))
}

fn string_of<'a>(map: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    map.get(key).and_then(Value::as_str)
}

/// Present and not null (`!= null` in the extension; a missing key counts as null).
fn set(map: &Map<String, Value>, key: &str) -> bool {
    map.get(key).is_some_and(|value| !value.is_null())
}

fn server_refresh(raw: Option<&Value>) -> Check<Option<Value>> {
    let Some(raw) = raw else { return Ok(None) };
    let fields = ["link_kind", "version_number"];
    let map = exact(raw, &fields, &fields)?;
    let kind = string_of(map, "link_kind");
    let version = integral(&map["version_number"]).filter(|v| (2..=MAX_VERSION).contains(v));
    match (kind, version) {
        (Some(kind @ ("application" | "test_result")), Some(version)) => {
            Ok(Some(json!({"link_kind": kind, "version_number": version})))
        }
        _ => Err(bad("invalid_server_owned_refresh")),
    }
}

/// Normalize the payload: the field allow-list, scalar column types and integer forms.
fn payload_of(raw: &Value) -> Check<Map<String, Value>> {
    let map = exact(raw, &LEGACY_EMBED_FIELDS, &["embed_id", "hashed_user_id"])?;
    let mut out = Map::new();
    for (key, value) in map {
        let field = key.as_str();
        let kept = if value.is_null() || JSON_FIELDS.contains(&field) {
            value.clone()
        } else if BOOLEAN_FIELDS.contains(&field) {
            if !value.is_boolean() {
                return Err(bad("invalid_request"));
            }
            value.clone()
        } else if INTEGER_FIELDS.contains(&field) {
            if field == "version_number" {
                json!(logical(Some(value))?)
            } else {
                let number = integral(value).filter(|n| i32::try_from(*n).is_ok());
                json!(number.ok_or_else(|| bad("invalid_request"))?)
            }
        } else if value.is_string() {
            value.clone()
        } else {
            return Err(bad("invalid_request"));
        };
        out.insert(key.clone(), kept);
    }
    Ok(out)
}

fn authored_binding(raw: &Value, embed: &str) -> Check<Value> {
    let fields = [
        "task_identity",
        "embed_id",
        "output_version",
        "content_commitment",
    ];
    let map = exact(raw, &fields, &fields)?;
    hex(map.get("task_identity"), "invalid_authored_asset_binding")?;
    hex(
        map.get("content_commitment"),
        "invalid_authored_asset_binding",
    )?;
    let version = logical(map.get("output_version"))?;
    if string_of(map, "embed_id") != Some(embed) || map["output_version"].is_null() {
        return Err(bad("invalid_authored_asset_binding"));
    }
    Ok(json!({
        "task_identity": map["task_identity"],
        "embed_id": embed,
        "output_version": version,
        "content_commitment": map["content_commitment"],
    }))
}

fn precondition(raw: &Value) -> Check<Value> {
    let fields = ["version", "ciphertext_sha256"];
    let map = exact(raw, &fields, &fields)?;
    if map["version"].is_null() && map["ciphertext_sha256"].is_null() {
        return Ok(json!({"version": null, "ciphertext_sha256": null}));
    }
    if map["version"].is_null() {
        return Err(bad("invalid_canonical_precondition"));
    }
    let version = logical(map.get("version"))?;
    hex(
        map.get("ciphertext_sha256"),
        "invalid_canonical_precondition",
    )?;
    Ok(json!({"version": version, "ciphertext_sha256": map["ciphertext_sha256"]}))
}

fn enrichment(raw: &Value, payload: &Map<String, Value>, bundle_given: bool) -> Check<Value> {
    let fields = ["expected_version", "expected_ciphertext_sha256"];
    let map = exact(raw, &fields, &fields)?;
    let version = safe_int(map.get("expected_version"), "invalid_enrichment_version")?;
    if version < 1 {
        return Err(bad("invalid_enrichment_version"));
    }
    hex(
        map.get("expected_ciphertext_sha256"),
        "invalid_enrichment_digest",
    )?;
    if bundle_given {
        return Err(bad("invalid_enrichment_context"));
    }
    for field in ENRICHMENT_FIELDS {
        if !payload.contains_key(field) {
            continue;
        }
        if field == "file_path" {
            text(payload.get(field), "invalid_enrichment_metadata", 4096)?;
        } else {
            hex(payload.get(field), "invalid_enrichment_metadata")?;
        }
    }
    if !ENRICHMENT_FIELDS
        .iter()
        .any(|field| payload.contains_key(*field))
    {
        return Err(bad("invalid_enrichment_metadata"));
    }
    Ok(
        json!({"expected_version": version, "expected_ciphertext_sha256": map["expected_ciphertext_sha256"]}),
    )
}

fn bundle(
    raw: &Value,
    payload: &Map<String, Value>,
    embed: &str,
    actor: &str,
    sha: &dyn Fn(&str) -> String,
) -> Check<Value> {
    let allowed = [
        "chat_id",
        "message_id",
        "hashed_team_id",
        "allow_new_personal_chat",
        "preflight_id",
        "key_wrappers",
        "recovery_record_id",
    ];
    let required = [
        "chat_id",
        "message_id",
        "hashed_team_id",
        "allow_new_personal_chat",
        "key_wrappers",
    ];
    let map = exact(raw, &allowed, &required)?;
    let chat = text(map.get("chat_id"), "invalid_bundle_chat", 128)?;
    let message = text(map.get("message_id"), "invalid_bundle_message", 255)?;
    if !map["hashed_team_id"].is_null() {
        hex(map.get("hashed_team_id"), "invalid_bundle_team")?;
    }
    if !map["allow_new_personal_chat"].is_boolean() {
        return Err(bad("invalid_bundle_scope"));
    }
    if set(map, "preflight_id") {
        text(map.get("preflight_id"), "invalid_bundle_preflight", 128)?;
    }
    let identity_ok = string_of(payload, "hashed_user_id") == Some(actor)
        && string_of(payload, "hashed_chat_id") == Some(sha(chat).as_str())
        && string_of(payload, "hashed_message_id") == Some(sha(message).as_str())
        && (!set(payload, "hashed_team_id")
            || payload.get("hashed_team_id") == map.get("hashed_team_id"))
        && string_of(payload, "encrypted_content").is_some_and(|value| !value.is_empty())
        && string_of(payload, "encrypted_type").is_some_and(|value| !value.is_empty());
    if !identity_ok {
        return Err(bad("bundle_identity_mismatch"));
    }
    let wrappers = match map["key_wrappers"].as_array() {
        Some(list) if list.len() == 2 => list,
        _ => return Err(bad("bundle_wrappers_missing")),
    };
    let fields = [
        "hashed_embed_id",
        "hashed_user_id",
        "hashed_chat_id",
        "key_type",
        "encrypted_embed_key",
        "created_at",
    ];
    let mut seen: Vec<&str> = Vec::new();
    let mut normalized = Vec::new();
    for raw_wrapper in wrappers {
        let wrapper = exact(raw_wrapper, &fields, &fields)?;
        let kind = string_of(wrapper, "key_type").unwrap_or("");
        let chat_hash = if kind == "chat" {
            json!(sha(chat))
        } else {
            Value::Null
        };
        if !matches!(kind, "master" | "chat")
            || seen.contains(&kind)
            || string_of(wrapper, "hashed_embed_id") != Some(sha(embed).as_str())
            || string_of(wrapper, "hashed_user_id") != Some(actor)
            || wrapper["hashed_chat_id"] != chat_hash
        {
            return Err(bad("bundle_wrapper_scope_mismatch"));
        }
        seen.push(kind);
        text(
            wrapper.get("encrypted_embed_key"),
            "invalid_bundle_wrapper",
            MAX_CIPHERTEXT_BYTES,
        )?;
        let created = safe_int(wrapper.get("created_at"), "invalid_bundle_wrapper")?;
        let mut entry = wrapper.clone();
        entry.insert("created_at".to_owned(), json!(created));
        normalized.push(Value::Object(entry));
    }
    if !(seen.contains(&"master") && seen.contains(&"chat")) {
        return Err(bad("bundle_wrappers_missing"));
    }
    let mut out = map.clone();
    out.insert("key_wrappers".to_owned(), Value::Array(normalized));
    Ok(Value::Object(out))
}

/// The catalog projection a non-enrichment write may carry (`invalid_catalog_context`).
fn catalog_context_ok(payload: &Map<String, Value>, embed: &str) -> bool {
    let app = string_of(payload, "app_id").is_some_and(|id| {
        let mut bytes = id.bytes();
        bytes.next().is_some_and(|b| b.is_ascii_lowercase())
            && id.len() <= 64
            && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    });
    let skill = string_of(payload, "skill_id").is_some_and(|id| {
        let mut bytes = id.bytes();
        bytes.next().is_some_and(|b| b.is_ascii_lowercase())
            && id.len() <= 64
            && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
    });
    let parent = string_of(payload, "parent_embed_id").filter(|id| !id.is_empty());
    app && skill
        && (!set(payload, "hashed_team_id")
            || string_of(payload, "hashed_team_id").is_some_and(is_hex64))
        && (!set(payload, "workspace_origin")
            || string_of(payload, "workspace_origin") == Some("chat"))
        && string_of(payload, "root_embed_id") == Some(parent.unwrap_or(embed))
}

/// Validate a `legacy-embed-write` body in the extension's order.
pub(crate) fn legacy_write_request(
    raw: &Value,
    sha: &dyn Fn(&str) -> String,
) -> Check<LegacyWrite> {
    let allowed = [
        "embed_id",
        "actor_user_hash",
        "payload",
        "bundle_context",
        "canonical_metadata_enrichment",
        "canonical_precondition",
        "authored_asset_binding",
        "server_owned_refresh",
    ];
    let input = exact(raw, &allowed, &["embed_id", "actor_user_hash", "payload"])?;
    let refresh = server_refresh(input.get("server_owned_refresh"))?;
    let embed = text(input.get("embed_id"), "invalid_embed_id", 512)?;
    let actor = hex(input.get("actor_user_hash"), "invalid_actor")?;
    let payload = payload_of(&input["payload"])?;
    if string_of(&payload, "embed_id") != Some(embed) {
        return Err(bad("invalid_embed_id"));
    }
    let binding = input
        .get("authored_asset_binding")
        .map(|value| authored_binding(value, embed))
        .transpose()?;
    let precondition = input
        .get("canonical_precondition")
        .map(precondition)
        .transpose()?;
    let enriched = input
        .get("canonical_metadata_enrichment")
        .map(|value| enrichment(value, &payload, input.contains_key("bundle_context")))
        .transpose()?;
    let bundled = input
        .get("bundle_context")
        .map(|value| bundle(value, &payload, embed, actor, sha))
        .transpose()?;
    // The WebSocket handler validates the client ciphertext first; stay fail closed here.
    if string_of(&payload, "encryption_mode") == Some("vault")
        || string_of(&payload, "encrypted_content")
            .is_some_and(|value| value.starts_with("vault:v1:"))
    {
        return Err(bad("invalid_ciphertext"));
    }
    let catalog = [
        "app_id",
        "skill_id",
        "hashed_team_id",
        "workspace_origin",
        "root_embed_id",
    ];
    if catalog.iter().any(|field| set(&payload, field))
        && enriched.is_none()
        && !catalog_context_ok(&payload, embed)
    {
        return Err(bad("invalid_catalog_context"));
    }
    debug_assert!(is_str(payload.get("embed_id")));
    Ok(LegacyWrite {
        embed: embed.to_owned(),
        actor: actor.to_owned(),
        payload: Value::Object(payload),
        bundle: bundled,
        enrichment: enriched,
        precondition,
        binding,
        refresh,
    })
}

#[cfg(test)]
#[path = "embed_legacy_write_request_tests.rs"]
mod tests;
