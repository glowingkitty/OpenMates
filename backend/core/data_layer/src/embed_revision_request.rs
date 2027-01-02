//! Request validation for the embed revision routes of the former
//! embed-version-transaction extension (`validateRequest`, `commitChatDiagramRevision`,
//! `publishEmbedSnapshot`, `writeLegacyEmbedKey`, `writeLegacyEmbedDiff` input checks in
//! `operations.js`). Same checks, same order, same error codes; ciphertext strings are
//! length checked and passed on byte for byte. `stable_json` reproduces `stableJson` so
//! the payload digest (SHA-256 of that text, computed in SQL) matches the extension's.

use std::collections::BTreeSet;

use axum::http::StatusCode;
use serde_json::{Map, Value, json};

/// A refusal: HTTP status plus the extension's stable error code.
pub(crate) type Fail = (StatusCode, &'static str);
pub(crate) type Check<T> = Result<T, Fail>;

const MAX_CIPHERTEXT_BYTES: usize = 4 * 1024 * 1024;
const MAX_SAFE: i64 = 2_147_483_646;
const SANDBOX_ORIGIN: &str = "project_sandbox";

pub(crate) fn bad(code: &'static str) -> Fail {
    (StatusCode::BAD_REQUEST, code)
}

fn forbidden(code: &'static str) -> Fail {
    (StatusCode::FORBIDDEN, code)
}

fn object(value: &Value) -> Check<&Map<String, Value>> {
    value.as_object().ok_or_else(|| bad("invalid_request"))
}

pub(crate) fn exact<'a>(
    value: &'a Value,
    allowed: &[&str],
    required: &[&str],
) -> Check<&'a Map<String, Value>> {
    let map = object(value)?;
    if map.keys().any(|key| !allowed.contains(&key.as_str()))
        || required.iter().any(|key| !map.contains_key(*key))
    {
        return Err(bad("invalid_request"));
    }
    Ok(map)
}

pub(crate) fn text<'a>(value: Option<&'a Value>, code: &'static str, max: usize) -> Check<&'a str> {
    match value.and_then(Value::as_str) {
        Some(text) if !text.is_empty() && text.len() <= max => Ok(text),
        _ => Err(bad(code)),
    }
}

pub(crate) fn is_hex64(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

pub(crate) fn hex<'a>(value: Option<&'a Value>, code: &'static str) -> Check<&'a str> {
    let text = text(value, code, 64)?;
    if is_hex64(text) {
        Ok(text)
    } else {
        Err(bad(code))
    }
}

/// `Number.isSafeInteger` within `0..=2147483646` (JSON `3.0` counts as 3).
pub(crate) fn safe_int(value: Option<&Value>, code: &'static str) -> Check<i64> {
    let number = value.and_then(Value::as_f64).ok_or_else(|| bad(code))?;
    if number.fract() == 0.0 && (0.0..=MAX_SAFE as f64).contains(&number) {
        Ok(number as i64)
    } else {
        Err(bad(code))
    }
}

fn operation_id(value: Option<&Value>) -> Check<&str> {
    let id = text(value, "invalid_operation_id", 128)?;
    if id
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-'))
    {
        Ok(id)
    } else {
        Err(bad("invalid_operation_id"))
    }
}

/// UUID version 5 with the RFC variant, lowercase (`UUID_V5_RE`).
pub(crate) fn is_uuid_v5(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            14 => *byte == b'5',
            19 => matches!(byte, b'8' | b'9' | b'a' | b'b'),
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        })
}

fn optional_cipher(map: &Map<String, Value>, key: &str) -> Check<Value> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(Value::Null),
        value => Ok(json!(text(
            value,
            "invalid_ciphertext",
            MAX_CIPHERTEXT_BYTES
        )?)),
    }
}

fn head(raw: &Value) -> Check<Value> {
    let fields = [
        "encrypted_content",
        "encrypted_text_preview",
        "encrypted_diff",
        "status",
        "updated_at",
    ];
    let map = exact(raw, &fields, &["encrypted_content"])?;
    let mut out = Map::new();
    let content = text(
        map.get("encrypted_content"),
        "invalid_ciphertext",
        MAX_CIPHERTEXT_BYTES,
    )?;
    out.insert("encrypted_content".into(), json!(content));
    for key in ["encrypted_text_preview", "encrypted_diff"] {
        if map.contains_key(key) {
            out.insert(key.into(), optional_cipher(map, key)?);
        }
    }
    if map.contains_key("status") {
        out.insert(
            "status".into(),
            json!(text(map.get("status"), "invalid_status", 64)?),
        );
    }
    if map.contains_key("updated_at") {
        out.insert(
            "updated_at".into(),
            json!(safe_int(map.get("updated_at"), "invalid_timestamp")?),
        );
    }
    Ok(Value::Object(out))
}

fn history_rows(raw: Option<&Value>, new_revision: i64) -> Check<Value> {
    let rows = raw
        .and_then(Value::as_array)
        .filter(|rows| (1..=2).contains(&rows.len()))
        .ok_or_else(|| bad("invalid_history_rows"))?;
    let mut out: Vec<(i64, Value)> = Vec::new();
    for raw_row in rows {
        let row = exact(
            raw_row,
            &[
                "version_number",
                "encrypted_snapshot",
                "encrypted_patch",
                "created_at",
            ],
            &["version_number", "created_at"],
        )?;
        let version = safe_int(row.get("version_number"), "invalid_history_rows")?;
        if version != 1 && version != new_revision {
            return Err(bad("invalid_history_rows"));
        }
        let snapshot = optional_cipher(row, "encrypted_snapshot")?;
        let patch = optional_cipher(row, "encrypted_patch")?;
        if (version == 1 && (snapshot.is_null() || !patch.is_null()))
            || (version > 1 && patch.is_null())
        {
            return Err(bad("invalid_history_rows"));
        }
        let created = safe_int(row.get("created_at"), "invalid_timestamp")?;
        out.push((
            version,
            json!({"version_number": version, "encrypted_snapshot": snapshot,
                   "encrypted_patch": patch, "created_at": created}),
        ));
    }
    let distinct: BTreeSet<i64> = out.iter().map(|(version, _)| *version).collect();
    if !out.iter().any(|(version, _)| *version == new_revision) || distinct.len() != out.len() {
        return Err(bad("invalid_history_rows"));
    }
    out.sort_by_key(|(version, _)| *version);
    Ok(Value::Array(out.into_iter().map(|(_, row)| row).collect()))
}

fn create(raw: Option<&Value>, expected: i64, embed_id: &str, sandbox: bool) -> Check<Value> {
    let raw = match raw {
        None | Some(Value::Null) => return Ok(Value::Null),
        Some(raw) => raw,
    };
    if expected != 0 || !is_uuid_v5(embed_id) {
        return Err(bad("invalid_create"));
    }
    let required = [
        "project_item_id",
        "encrypted_type",
        "target_id_encrypted",
        "encrypted_display_name",
        "encrypted_metadata",
        "key_wrappers",
    ];
    let map = exact(raw, &required, &required)?;
    let item = text(map.get("project_item_id"), "invalid_create", 36)?;
    if !is_uuid_v5(item) {
        return Err(bad("invalid_create"));
    }
    let types: &[&str] = if sandbox {
        &["project"]
    } else {
        &["project", "chat"]
    };
    let wrappers = map
        .get("key_wrappers")
        .and_then(Value::as_array)
        .filter(|rows| rows.len() == types.len())
        .ok_or_else(|| bad("invalid_key_wrappers"))?;
    let mut seen = BTreeSet::new();
    let mut parsed = Vec::new();
    for raw_wrapper in wrappers {
        let wrapper = exact(
            raw_wrapper,
            &["key_type", "encrypted_embed_key", "created_at"],
            &["key_type", "encrypted_embed_key", "created_at"],
        )?;
        let key_type = wrapper
            .get("key_type")
            .and_then(Value::as_str)
            .filter(|kind| types.contains(kind))
            .ok_or_else(|| bad("invalid_key_wrappers"))?;
        let key = text(
            wrapper.get("encrypted_embed_key"),
            "invalid_key_wrappers",
            MAX_CIPHERTEXT_BYTES,
        )?;
        let created = safe_int(wrapper.get("created_at"), "invalid_timestamp")?;
        seen.insert(key_type);
        parsed
            .push(json!({"key_type": key_type, "encrypted_embed_key": key, "created_at": created}));
    }
    if seen.len() != types.len() {
        return Err(bad("invalid_key_wrappers"));
    }
    let cipher = |key: &str| text(map.get(key), "invalid_create", MAX_CIPHERTEXT_BYTES);
    Ok(json!({
        "project_item_id": item,
        "encrypted_type": cipher("encrypted_type")?,
        "target_id_encrypted": cipher("target_id_encrypted")?,
        "encrypted_display_name": cipher("encrypted_display_name")?,
        "encrypted_metadata": cipher("encrypted_metadata")?,
        "key_wrappers": parsed,
    }))
}

/// Host check for the sandbox object-storage URL (`new URL` plus the extension's rules):
/// https only, no credentials, port, query or fragment, host under the storage domain.
fn storage_url_ok(url: &str) -> bool {
    let Some(rest) = url
        .get(..8)
        .filter(|scheme| scheme.eq_ignore_ascii_case("https://"))
        .map(|_| &url[8..])
    else {
        return false;
    };
    let host = rest.split('/').next().unwrap_or("");
    !rest.contains(['?', '#', '@', '\\', ' '])
        && !host.contains(':')
        && host
            .to_ascii_lowercase()
            .ends_with(".your-objectstorage.com")
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-'))
}

fn sandbox_media(raw: &Value, body: &Value, sha: &dyn Fn(&str) -> String) -> Check<Value> {
    let invalid = || bad("invalid_sandbox_media");
    let fields = [
        "user_id",
        "object_key",
        "base_url",
        "region",
        "size_bytes",
        "ciphertext_sha256",
    ];
    if body["origin_sandbox"] != json!(true)
        || body["create"].is_null()
        || body["expected_revision"] != json!(0)
    {
        return Err(invalid());
    }
    let media = exact(raw, &fields, &fields)?;
    let user = text(media.get("user_id"), "invalid_sandbox_media", 64)?;
    let owner = sha(user);
    let operation = body["operation_id"].as_str().unwrap_or("");
    let valid_op = operation.len() == 36
        && operation
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f' | b'-'));
    if body["actor_user_hash"].as_str() != Some(owner.as_str()) || !valid_op {
        return Err(invalid());
    }
    let project_hash = sha(body["project_id"].as_str().unwrap_or(""));
    let object_key = format!("project-outputs/{owner}/{project_hash}/{operation}.enc");
    let region_ok = media
        .get("region")
        .and_then(Value::as_str)
        .is_some_and(|region| {
            (2..=12).contains(&region.len())
                && region
                    .bytes()
                    .all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9'))
        });
    if media.get("object_key").and_then(Value::as_str) != Some(object_key.as_str()) || !region_ok {
        return Err(invalid());
    }
    let url = text(media.get("base_url"), "invalid_sandbox_media", 1024)?;
    let size = safe_int(media.get("size_bytes"), "invalid_sandbox_media")?;
    if !storage_url_ok(url) || size == 0 || size > 24 * 1024 * 1024 {
        return Err(invalid());
    }
    Ok(json!({
        "user_id": user, "object_key": object_key, "base_url": url,
        "region": media["region"], "size_bytes": size,
        "ciphertext_sha256": hex(media.get("ciphertext_sha256"), "invalid_sandbox_media")?,
    }))
}

/// `validateRequest`: the normalized body of `POST /` (commitEmbedRevision).
/// `sha` hashes text with SHA-256 for the sandbox object-key check.
pub(crate) fn commit_request(raw: &Value, sha: &dyn Fn(&str) -> String) -> Check<Value> {
    let fields = [
        "operation_id",
        "embed_id",
        "project_id",
        "chat_id",
        "proposal_digest",
        "team_id",
        "expected_revision",
        "head",
        "history_rows",
        "create",
        "actor_user_hash",
        "origin",
        "sandbox_media",
    ];
    let required = [
        "operation_id",
        "embed_id",
        "project_id",
        "chat_id",
        "proposal_digest",
        "expected_revision",
        "head",
        "history_rows",
        "actor_user_hash",
    ];
    let body = exact(raw, &fields, &required)?;
    let operation = operation_id(body.get("operation_id"))?;
    let expected = safe_int(body.get("expected_revision"), "invalid_expected_revision")?;
    let new_revision = expected + 1;
    let team = match body.get("team_id") {
        None | Some(Value::Null) => Value::Null,
        value => json!(text(value, "invalid_team_id", 512)?),
    };
    let embed = text(body.get("embed_id"), "invalid_embed_id", 512)?;
    let sandbox = match body.get("origin") {
        None | Some(Value::Null) => false,
        Some(Value::String(origin)) if origin == SANDBOX_ORIGIN => true,
        _ => return Err(bad("invalid_origin")),
    };
    let project = text(body.get("project_id"), "invalid_project_id", 512)?;
    let chat = text(body.get("chat_id"), "invalid_chat_id", 512)?;
    let proposal = hex(body.get("proposal_digest"), "invalid_proposal_digest")?;
    let head = head(&body["head"])?;
    let rows = history_rows(body.get("history_rows"), new_revision)?;
    let created = create(body.get("create"), expected, embed, sandbox)?;
    let actor = hex(body.get("actor_user_hash"), "invalid_actor")?;
    let mut out = json!({
        "operation_id": operation, "embed_id": embed, "project_id": project, "chat_id": chat,
        "proposal_digest": proposal, "team_id": team, "expected_revision": expected,
        "head": head, "history_rows": rows, "create": created, "actor_user_hash": actor,
    });
    if let Some(raw_media) = body.get("sandbox_media") {
        let context = json!({
            "origin_sandbox": sandbox, "create": out["create"], "expected_revision": expected,
            "operation_id": operation, "project_id": project, "actor_user_hash": actor,
        });
        out["sandbox_media"] = sandbox_media(raw_media, &context, sha)?;
    }
    Ok(out)
}

/// Input checks of `commitChatDiagramRevision`; returns the body whose stable JSON is the digest source.
pub(crate) fn diagram_request(raw: &Value) -> Check<Value> {
    let fields = [
        "operation_id",
        "embed_id",
        "chat_id",
        "team_id",
        "expected_revision",
        "expected_content_hash",
        "head",
        "history_rows",
        "actor_user_hash",
    ];
    let required = [
        "operation_id",
        "embed_id",
        "chat_id",
        "expected_revision",
        "expected_content_hash",
        "head",
        "history_rows",
        "actor_user_hash",
    ];
    let input = exact(raw, &fields, &required)?;
    let operation = operation_id(input.get("operation_id"))?;
    let embed = text(input.get("embed_id"), "invalid_embed_id", 512)?;
    if is_uuid_v5(embed) {
        return Err(forbidden("project_context_required"));
    }
    let chat = text(input.get("chat_id"), "invalid_chat_id", 512)?;
    let actor = hex(input.get("actor_user_hash"), "invalid_actor")?;
    let team = match input.get("team_id") {
        None | Some(Value::Null) => Value::Null,
        value => json!(text(value, "invalid_team_id", 512)?),
    };
    let expected = safe_int(input.get("expected_revision"), "invalid_expected_revision")?;
    if expected < 1 {
        return Err(bad("invalid_expected_revision"));
    }
    let expected_hash = hex(input.get("expected_content_hash"), "invalid_content_hash")?;
    let head_fields = [
        "encrypted_content",
        "encrypted_text_preview",
        "content_hash",
        "status",
        "updated_at",
    ];
    let head_map = exact(
        &input["head"],
        &head_fields,
        &["encrypted_content", "content_hash", "status", "updated_at"],
    )?;
    let mut next = Map::new();
    next.insert(
        "encrypted_content".into(),
        json!(text(
            head_map.get("encrypted_content"),
            "invalid_ciphertext",
            MAX_CIPHERTEXT_BYTES
        )?),
    );
    next.insert(
        "content_hash".into(),
        json!(hex(head_map.get("content_hash"), "invalid_content_hash")?),
    );
    let status = text(head_map.get("status"), "invalid_status", 64)?;
    next.insert("status".into(), json!(status));
    next.insert(
        "updated_at".into(),
        json!(safe_int(head_map.get("updated_at"), "invalid_timestamp")?),
    );
    if status != "finished" {
        return Err(bad("invalid_status"));
    }
    if head_map.contains_key("encrypted_text_preview") {
        next.insert(
            "encrypted_text_preview".into(),
            optional_cipher(head_map, "encrypted_text_preview")?,
        );
    }
    let rows = history_rows(input.get("history_rows"), expected + 1)?;
    Ok(json!({
        "operation_id": operation, "embed_id": embed, "chat_id": chat, "team_id": team,
        "expected_revision": expected, "expected_content_hash": expected_hash,
        "head": Value::Object(next), "history_rows": rows, "actor_user_hash": actor,
    }))
}

/// Parsed arguments of `publishEmbedSnapshot`.
pub(crate) struct Snapshot {
    pub embed: String,
    pub version: i64,
    pub expected: i64,
    pub cipher: String,
    pub operation: String,
    pub actor: String,
    pub project: Option<String>,
    pub team: Option<String>,
}

/// Input checks of `publishEmbedSnapshot`.
pub(crate) fn snapshot_request(raw: &Value) -> Check<Snapshot> {
    let required = [
        "embed_id",
        "version_number",
        "expected_revision",
        "encrypted_snapshot",
        "operation_id",
        "actor_user_hash",
    ];
    let mut fields = required.to_vec();
    fields.extend(["project_id", "team_id"]);
    let input = exact(raw, &fields, &required)?;
    let embed = text(input.get("embed_id"), "invalid_embed_id", 512)?;
    let version = safe_int(input.get("version_number"), "invalid_version")?;
    let expected = safe_int(input.get("expected_revision"), "invalid_expected_revision")?;
    let cipher = text(
        input.get("encrypted_snapshot"),
        "invalid_ciphertext",
        MAX_CIPHERTEXT_BYTES,
    )?;
    let operation = text(input.get("operation_id"), "invalid_operation_id", 128)?;
    let operation_ok = operation
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b':' | b'-'));
    if !operation_ok || version < 2 || version > expected {
        return Err(bad("invalid_snapshot"));
    }
    let actor = hex(input.get("actor_user_hash"), "invalid_actor")?;
    let optional = |key: &str, code: &'static str| -> Check<Option<String>> {
        match input.get(key) {
            None | Some(Value::Null) => Ok(None),
            value => Ok(Some(text(value, code, 512)?.to_owned())),
        }
    };
    let project = optional("project_id", "invalid_project_id")?;
    let team = optional("team_id", "invalid_team_id")?;
    if team.is_some() && project.is_none() {
        return Err(bad("invalid_project_id"));
    }
    Ok(Snapshot {
        embed: embed.to_owned(),
        version,
        expected,
        cipher: cipher.to_owned(),
        operation: operation.to_owned(),
        actor: actor.to_owned(),
        project,
        team,
    })
}

/// Parsed arguments of `writeLegacyEmbedKey`.
pub(crate) struct KeyWrite {
    pub embed: String,
    pub actor: String,
    pub hashed_embed: String,
    pub key_type: String,
    pub hashed_chat: Option<String>,
    pub key: String,
    pub created: i64,
}

/// Input checks of `writeLegacyEmbedKey`; `sha` hashes the embed id for the scope check.
pub(crate) fn key_request(raw: &Value, sha: &dyn Fn(&str) -> String) -> Check<KeyWrite> {
    let input = exact(
        raw,
        &["embed_id", "actor_user_hash", "wrapper"],
        &["embed_id", "actor_user_hash", "wrapper"],
    )?;
    let embed = text(input.get("embed_id"), "invalid_embed_id", 512)?;
    let actor = hex(input.get("actor_user_hash"), "invalid_actor")?;
    let fields = [
        "hashed_embed_id",
        "key_type",
        "hashed_chat_id",
        "hashed_user_id",
        "encrypted_embed_key",
        "created_at",
    ];
    let wrapper = exact(&input["wrapper"], &fields, &fields)?;
    let key_type = wrapper
        .get("key_type")
        .and_then(Value::as_str)
        .unwrap_or("");
    let chat = &wrapper["hashed_chat_id"];
    let embed_hash = sha(embed);
    if wrapper["hashed_embed_id"].as_str() != Some(embed_hash.as_str())
        || wrapper["hashed_user_id"].as_str() != Some(actor)
        || !matches!(key_type, "master" | "chat")
        || (key_type == "master" && !chat.is_null())
    {
        return Err(bad("invalid_wrapper_scope"));
    }
    if key_type == "chat" {
        hex(Some(chat), "invalid_wrapper_scope")?;
    }
    let key = text(
        wrapper.get("encrypted_embed_key"),
        "invalid_wrapper",
        MAX_CIPHERTEXT_BYTES,
    )?;
    let created = safe_int(wrapper.get("created_at"), "invalid_wrapper")?;
    Ok(KeyWrite {
        embed: embed.to_owned(),
        actor: actor.to_owned(),
        hashed_embed: embed_hash,
        key_type: key_type.to_owned(),
        hashed_chat: chat.as_str().map(str::to_owned),
        key: key.to_owned(),
        created,
    })
}

/// Parsed arguments of `writeLegacyEmbedDiff`.
pub(crate) struct DiffWrite {
    pub embed: String,
    pub actor: String,
    pub version: i64,
    pub snapshot: Option<String>,
    pub patch: Option<String>,
    pub created: i64,
    pub created_given: bool,
    pub canonical: String,
}

/// Input checks of `writeLegacyEmbedDiff`; `now` is the epoch second used when `created_at` is absent.
pub(crate) fn diff_request(raw: &Value, now: i64) -> Check<DiffWrite> {
    let input = exact(
        raw,
        &["embed_id", "actor_user_hash", "row"],
        &["embed_id", "actor_user_hash", "row"],
    )?;
    let embed = text(input.get("embed_id"), "invalid_embed_id", 512)?;
    let actor = hex(input.get("actor_user_hash"), "invalid_actor")?;
    let row = exact(
        &input["row"],
        &[
            "version_number",
            "encrypted_snapshot",
            "encrypted_patch",
            "created_at",
        ],
        &["version_number", "encrypted_snapshot", "encrypted_patch"],
    )?;
    let version = safe_int(row.get("version_number"), "invalid_version")?;
    if version < 1 {
        return Err(bad("invalid_version"));
    }
    let cipher = |key: &str| -> Check<Option<String>> {
        match row.get(key) {
            Some(Value::Null) => Ok(None),
            value => Ok(Some(
                text(value, "invalid_ciphertext", MAX_CIPHERTEXT_BYTES)?.to_owned(),
            )),
        }
    };
    let snapshot = cipher("encrypted_snapshot")?;
    let patch = cipher("encrypted_patch")?;
    if (version == 1 && (snapshot.is_none() || patch.is_some()))
        || (version > 1 && patch.is_none() && snapshot.is_none())
    {
        return Err(bad("invalid_history"));
    }
    let created_given = !matches!(row.get("created_at"), None | Some(Value::Null));
    let created = if created_given {
        safe_int(row.get("created_at"), "invalid_timestamp")?
    } else {
        now
    };
    if created <= 0 {
        return Err(bad("invalid_timestamp"));
    }
    let canonical =
        serde_json::to_string(&json!([snapshot, patch])).map_err(|_| bad("invalid_ciphertext"))?;
    Ok(DiffWrite {
        embed: embed.to_owned(),
        actor: actor.to_owned(),
        version,
        snapshot,
        patch,
        created,
        created_given,
        canonical,
    })
}

/// `stableJson`: compact JSON with object keys sorted, matching the extension's digest input.
pub(crate) fn stable_json(value: &Value) -> String {
    match value {
        Value::Array(items) => {
            let parts: Vec<String> = items.iter().map(stable_json).collect();
            format!("[{}]", parts.join(","))
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_by(|left, right| left.encode_utf16().cmp(right.encode_utf16()));
            let parts: Vec<String> = keys
                .into_iter()
                .map(|key| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(key).unwrap_or_default(),
                        stable_json(&map[key])
                    )
                })
                .collect();
            format!("{{{}}}", parts.join(","))
        }
        // JSON.stringify prints numbers with JavaScript's Number::toString, not serde's form.
        Value::Number(number) => crate::js_number::js_number_text(number),
        other => serde_json::to_string(other).unwrap_or_default(),
    }
}
