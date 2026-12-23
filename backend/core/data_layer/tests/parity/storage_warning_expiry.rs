//! Storage warning units and storage expiry: freeze_storage_warning_units,
//! list_storage_warning_units, apply_storage_expiry and the Team freeze and apply.
//! Each flow runs once per backend on identical synthetic rows (reset between); replies
//! and the resulting rows must be equal. Named deviation `tombstone_ids_by_count`: the
//! tombstone ids are random per run, so replies and stored audits compare their count and
//! the tombstone rows are compared without ids. The Team success path needs logical S3
//! fixtures and Team delivery receipts and is exercised through the shared discovery and
//! expiry code by the personal flow only.

use serde_json::{Value, json};

use crate::support::{Parity, Reply, assert_same};

const TOKEN: &str = "OPENMATES_DATA_STORAGE_BILLING_TOKEN";
const EXTENSION: &str = "/sub-chat-orchestration-transaction";
const ROUTE: &str = "/internal/v1/storage-billing";
const START: u64 = 1_700_000_000;
const WEEK: u64 = 604_800;

const USER: &str = "7a1c0000-0000-4000-8000-0000005b0101";
const OWNER: &str = "628a11c5bc3ec0831721d6b857a3652a97e402e0ea81fcb9098498d2520b416c";
const EPISODE: &str = "7a1c0000-0000-4000-8000-0000005b01e1";
const OTHER_EPISODE: &str = "7a1c0000-0000-4000-8000-0000005b01e2";
const PERIOD: &str = "storage-period-expiry-one";
const UPLOAD_A: &str = "7a1c0000-0000-4000-8000-0000005b0111";
const UPLOAD_B: &str = "7a1c0000-0000-4000-8000-0000005b0112";
const BALANCE: &str = "balance-snapshot-one";
const SOURCE: &str = "legacy-upload-files-v1";

const TEAM: &str = "5c3e0000000000000000000000000000000000000000000000000000000b0083";
const TEAM_USER: &str = "7a1c0000-0000-4000-8000-0000005b0102";
const TEAM_PERIOD: &str = "team-storage-period-expiry-one";

/// Row counts (no contents) per condition that makes the global storage reference inventory
/// ambiguous; printed when a call answers `storage_reference_inventory_incomplete`.
const AMBIGUITY_COUNTS: &str = "SELECT
 (SELECT count(*) FROM embeds WHERE s3_file_keys IS NOT NULL AND jsonb_typeof(s3_file_keys::jsonb)<>'array') AS embeds_non_array_keys,
 (SELECT count(*) FROM upload_files WHERE files_metadata IS NULL OR jsonb_typeof(files_metadata::jsonb)<>'object') AS upload_files_bad_metadata,
 (SELECT count(*) FROM cold_archive_manifests WHERE file_references IS NULL OR jsonb_typeof(file_references::jsonb)<>'array') AS manifests_bad_references,
 (SELECT count(*) FROM chat_message_archive_pages WHERE large_objects IS NULL OR jsonb_typeof(large_objects::jsonb)<>'array') AS pages_bad_large_objects,
 (SELECT count(*) FROM embed_diffs WHERE
   (archive_state IS NOT NULL AND archive_state NOT IN ('hot','preparing','stale','copied','ready','reader_active','pruned'))
   OR (archive_state IN ('copied','ready','reader_active','pruned') AND coalesce(btrim(archive_object_key),'')='')
   OR (archive_state='preparing' AND coalesce(btrim(archive_pending_object_key),'')='')) AS embed_diffs_bad_archive_state,
 (SELECT count(*) FROM chat_recovery_outputs WHERE
   (payload_storage IS NOT NULL AND payload_storage NOT IN ('inline','s3'))
   OR (payload_storage='s3' AND coalesce(btrim(payload_s3_key),'')='')) AS recovery_outputs_bad_payload_storage,
 (SELECT count(*) FROM chat_recovery_outputs WHERE payload_storage IS NULL) AS recovery_outputs_null_storage";

/// One recorded call: label, expected HTTP status and the reply.
struct Call {
    label: String,
    status: u16,
    reply: Reply,
}

/// Replies and the rows one flow produced.
struct Outcome {
    calls: Vec<Call>,
    rows: Vec<Vec<Value>>,
}

/// Replaces `tombstone_ids` arrays by their length (named deviation, see the module doc).
fn tombstone_ids_by_count(value: &mut Value) {
    match value {
        Value::Object(map) => {
            let count = match map.get("tombstone_ids") {
                Some(Value::Array(items)) => Some(items.len()),
                _ => None,
            };
            if let Some(count) = count {
                map.insert("tombstone_ids".to_owned(), json!(count));
            }
            map.values_mut().for_each(tombstone_ids_by_count);
        }
        Value::Array(items) => items.iter_mut().for_each(tombstone_ids_by_count),
        _ => {}
    }
}

struct Runner<'a> {
    parity: &'a Parity,
    rust: bool,
    calls: Vec<Call>,
}

impl<'a> Runner<'a> {
    fn new(parity: &'a Parity, rust: bool) -> Self {
        Self {
            parity,
            rust,
            calls: Vec::new(),
        }
    }

    /// Sends one operation to this side's backend, records it and returns the raw body.
    async fn call(&mut self, label: &str, status: u16, operation: &str, data: Value) -> Value {
        let request = json!({"operation": operation, "data": data});
        let reply = if self.rust {
            self.parity.rust(ROUTE, TOKEN, &request).await
        } else {
            self.parity.directus(EXTENSION, &request).await
        };
        if reply.status == 409
            && reply
                .body
                .to_string()
                .contains("storage_reference_inventory_incomplete")
        {
            let counts = self.parity.rows(AMBIGUITY_COUNTS).await;
            eprintln!(
                "storage reference inventory ambiguous at {operation}/{label} (rust={}): row counts per condition {counts:?}",
                self.rust
            );
        }
        let mut body = reply.body.clone();
        tombstone_ids_by_count(&mut body);
        self.calls.push(Call {
            label: format!("{operation}/{label}"),
            status,
            reply: Reply {
                status: reply.status,
                body,
            },
        });
        reply.body
    }
}

async fn compare(parity: &Parity, flow: impl AsyncFn(&Parity, bool) -> Outcome) {
    let legacy = flow(parity, false).await;
    let rust = flow(parity, true).await;
    assert_eq!(legacy.calls.len(), rust.calls.len());
    for (left, right) in legacy.calls.iter().zip(&rust.calls) {
        assert_same(&left.label, &left.reply, &right.reply, left.status);
    }
    assert_eq!(legacy.rows, rust.rows, "resulting rows differ");
}

fn owner(extra: Value) -> Value {
    let mut body = json!({"protocol_version": 1, "user_id": USER, "hashed_user_id": OWNER});
    for (key, value) in extra.as_object().into_iter().flatten() {
        body[key] = value.clone();
    }
    body
}

async fn clean_personal(parity: &Parity) {
    parity
        .exec(&format!(
            "DELETE FROM storage_billing_warning_units WHERE hashed_user_id = '{OWNER}';
             DELETE FROM storage_billing_periods WHERE hashed_user_id = '{OWNER}';
             DELETE FROM storage_billing_owner_state WHERE id = '{OWNER}';
             DELETE FROM upload_files WHERE user_id = '{USER}';
             DELETE FROM email_deliveries
               WHERE delivery_key LIKE 'storage-billing-warning:%:directus_user:{USER}:%';
             DELETE FROM storage_deletion_tombstones WHERE object_key LIKE 'user-a/%' OR object_key LIKE 'user-b/%';
             DELETE FROM storage_replication_jobs WHERE object_key LIKE 'user-a/%' OR object_key LIKE 'user-b/%';
             DELETE FROM directus_users WHERE id = '{USER}';"
        ))
        .await;
}

/// One user with a 1.4 GB legacy upload debt: two 700 MB uploads, one unpaid period and a
/// fixed warning episode so ids derived from it are equal in both runs.
async fn seed_personal(parity: &Parity) {
    clean_personal(parity).await;
    parity
        .exec(&format!(
            "INSERT INTO directus_users (id, encrypted_credit_balance) VALUES ('{USER}', '{BALANCE}');
             INSERT INTO storage_billing_owner_state (id, user_id, episode_id, warning_count, updated_at)
               VALUES ('{OWNER}', '{USER}', '{EPISODE}', 0, now());
             INSERT INTO storage_billing_periods (id, user_id, hashed_user_id, period_start_at,
                 measured_bytes, credits_due, free_bytes, credits_per_gib, policy_version, source_version,
                 category_bytes, charge_id, state, created_at)
               VALUES ('{PERIOD}', '{USER}', '{OWNER}', {start}, '1400000000', 3, '1073741824', 3,
                 'legacy-upload-storage-1gb-3credits-week-v1', '{SOURCE}',
                 '{{\"legacy_uploads\":1400000000}}', 'storage:{OWNER}:expiry', 'unpaid',
                 to_timestamp({created}) AT TIME ZONE 'UTC');
             INSERT INTO upload_files (id, embed_id, user_id, file_size_bytes, files_metadata, created_at)
               VALUES ('{UPLOAD_A}', 'embed-expiry-a', '{USER}', 700000000,
                 '{{\"original\":{{\"s3_key\":\"user-a/original.bin\"}},\"preview\":{{\"s3_key\":\"user-a/preview.bin\"}}}}',
                 {a_at}),
                ('{UPLOAD_B}', 'embed-expiry-b', '{USER}', 700000000,
                 '{{\"original\":{{\"s3_key\":\"user-b/original.bin\"}}}}', {b_at});",
            start = START - 5 * WEEK,
            created = START - 1000,
            a_at = START - 5000,
            b_at = START - 4000,
        ))
        .await;
}

async fn personal_rows(parity: &Parity) -> Vec<Vec<Value>> {
    let queries = [
        format!(
            "SELECT id, unit_id, kind, resource_id, oldest_at, bytes, fingerprint,
                    membership::jsonb AS membership, object_references::jsonb AS object_references
             FROM storage_billing_warning_units WHERE hashed_user_id = '{OWNER}' ORDER BY unit_id"
        ),
        format!(
            "SELECT episode_id, warning_count, first_warning_at, last_warning_at, deadline_at,
                    advertised_not_before_at, selection_hash, selection_at, selected_bytes,
                    selection_source_version, selection_policy_version,
                    warned_period_ids::jsonb AS warned_period_ids,
                    expiry_audit::jsonb - 'tombstone_ids' AS expiry_audit,
                    jsonb_array_length(expiry_audit::jsonb -> 'tombstone_ids') AS expiry_tombstones
             FROM storage_billing_owner_state WHERE id = '{OWNER}'"
        ),
        format!(
            "SELECT id, state, waived_at IS NOT NULL AS waived, waived_episode_id,
                    waiver_audit::jsonb - 'tombstone_ids' AS waiver_audit
             FROM storage_billing_periods WHERE hashed_user_id = '{OWNER}' ORDER BY id"
        ),
        format!("SELECT id FROM upload_files WHERE user_id = '{USER}' ORDER BY id"),
        "SELECT idempotency_key, logical_bucket, object_key, generations::jsonb AS generations,
                generation_keys::jsonb AS generation_keys, purge_states::jsonb AS purge_states,
                state, version, attempts
         FROM storage_deletion_tombstones
         WHERE object_key LIKE 'user-a/%' OR object_key LIKE 'user-b/%' ORDER BY idempotency_key"
            .to_owned(),
    ];
    let mut rows = Vec::new();
    for query in &queries {
        rows.push(parity.rows(query).await);
    }
    rows
}

/// Freezes the selection, then reaches the four-notice state the expiry gate needs.
async fn warn_four_weeks(parity: &Parity, selection_hash: &str) {
    let first = START + 100;
    parity
        .exec(&format!(
            "UPDATE storage_billing_owner_state SET warning_count = 4, first_warning_at = {first},
               last_warning_at = {last}, deadline_at = {deadline}, advertised_not_before_at = {deadline}
             WHERE id = '{OWNER}';",
            last = first + 3 * WEEK,
            deadline = first + 4 * WEEK,
        ))
        .await;
    for stage in 1..=4u64 {
        let at = first + (stage - 1) * WEEK;
        parity
            .exec(&format!(
                "INSERT INTO email_deliveries (id, delivery_key, status, provider_message_id,
                     provider_delivery_state, sent_at, processing_started_at, provider_delivered_at,
                     storage_warning_acknowledged_at, metadata)
                 VALUES ('7a1c0000-0000-4000-8000-0000005b012{stage}',
                     'storage-billing-warning:{EPISODE}:directus_user:{USER}:week-{stage}', 'sent',
                     'msg-{stage}', 'delivered', to_timestamp({at}), to_timestamp({at}),
                     to_timestamp({at}), to_timestamp({at}),
                     '{{\"context\":{{\"unit_selection_hash\":\"{selection_hash}\",\"deadline_date\":\"2023-11-14\"}}}}')"
            ))
            .await;
    }
}

async fn freeze_flow(parity: &Parity, rust: bool) -> Outcome {
    seed_personal(parity).await;
    let mut run = Runner::new(parity, rust);
    let exec = |sql: String| async move { parity.exec(&sql).await };
    exec(format!(
        "UPDATE storage_billing_owner_state SET closed_at = now() WHERE id = '{OWNER}'"
    ))
    .await;
    let freeze = owner(json!({"now_at": START}));
    run.call(
        "owner_held",
        200,
        "freeze_storage_warning_units",
        freeze.clone(),
    )
    .await;
    exec(format!(
        "UPDATE storage_billing_owner_state SET closed_at = NULL WHERE id = '{OWNER}'"
    ))
    .await;
    run.call(
        "episode_mismatch",
        409,
        "freeze_storage_warning_units",
        owner(json!({"now_at": START, "episode_id": OTHER_EPISODE})),
    )
    .await;
    let mut wrong_owner = freeze.clone();
    wrong_owner["hashed_user_id"] = json!(TEAM);
    run.call(
        "owner_mismatch",
        403,
        "freeze_storage_warning_units",
        wrong_owner,
    )
    .await;
    exec(format!(
        "UPDATE storage_billing_owner_state SET warning_count = 1 WHERE id = '{OWNER}'"
    ))
    .await;
    run.call(
        "warning_selection_missing",
        200,
        "freeze_storage_warning_units",
        freeze.clone(),
    )
    .await;
    exec(format!(
        "UPDATE storage_billing_owner_state SET warning_count = 0 WHERE id = '{OWNER}';
         UPDATE storage_billing_periods SET state = 'paid' WHERE id = '{PERIOD}'"
    ))
    .await;
    run.call(
        "no_debt",
        200,
        "freeze_storage_warning_units",
        freeze.clone(),
    )
    .await;
    exec(format!(
        "UPDATE storage_billing_periods SET state = 'unpaid' WHERE id = '{PERIOD}';
         UPDATE upload_files SET file_size_bytes = 1 WHERE user_id = '{USER}'"
    ))
    .await;
    run.call(
        "within_free_storage",
        200,
        "freeze_storage_warning_units",
        freeze.clone(),
    )
    .await;
    exec(format!(
        "UPDATE upload_files SET file_size_bytes = 700000000 WHERE user_id = '{USER}'"
    ))
    .await;
    run.call(
        "frozen",
        200,
        "freeze_storage_warning_units",
        freeze.clone(),
    )
    .await;
    run.call("idempotent", 200, "freeze_storage_warning_units", freeze)
        .await;
    run.call(
        "list_all",
        200,
        "list_storage_warning_units",
        owner(json!({"episode_id": EPISODE})),
    )
    .await;
    let page = run
        .call(
            "list_first_page",
            200,
            "list_storage_warning_units",
            owner(json!({"limit": 1})),
        )
        .await;
    if let Some(cursor) = page.pointer("/data/next_after_unit_id") {
        run.call(
            "list_next_page",
            200,
            "list_storage_warning_units",
            owner(json!({"limit": 1, "after_unit_id": cursor})),
        )
        .await;
    }
    run.call(
        "list_episode_mismatch",
        409,
        "list_storage_warning_units",
        owner(json!({"episode_id": OTHER_EPISODE})),
    )
    .await;
    run.call(
        "list_bad_limit",
        400,
        "list_storage_warning_units",
        owner(json!({"limit": 101})),
    )
    .await;
    let rows = personal_rows(parity).await;
    clean_personal(parity).await;
    Outcome {
        calls: run.calls,
        rows,
    }
}

async fn apply_flow(parity: &Parity, rust: bool) -> Outcome {
    seed_personal(parity).await;
    let mut run = Runner::new(parity, rust);
    let frozen = run
        .call(
            "freeze",
            200,
            "freeze_storage_warning_units",
            owner(json!({"now_at": START})),
        )
        .await;
    let selection = frozen["data"]["unit_selection_hash"]
        .as_str()
        .expect("freeze returned a selection hash")
        .to_owned();
    warn_four_weeks(parity, &selection).await;
    let first = START + 100;
    let due = first + 4 * WEEK + 10;
    let apply = |extra: Value| {
        let mut body = owner(json!({
            "episode_id": EPISODE, "expected_encrypted_balance": BALANCE,
            "regions": ["eu", "us"], "now_at": due
        }));
        for (key, value) in extra.as_object().into_iter().flatten() {
            body[key] = value.clone();
        }
        body
    };
    run.call(
        "bad_regions",
        400,
        "apply_storage_expiry",
        apply(json!({"regions": []})),
    )
    .await;
    run.call(
        "episode_mismatch",
        409,
        "apply_storage_expiry",
        apply(json!({"episode_id": OTHER_EPISODE})),
    )
    .await;
    run.call(
        "stale_balance",
        409,
        "apply_storage_expiry",
        apply(json!({"expected_encrypted_balance": "other"})),
    )
    .await;
    run.call(
        "warning_gate",
        200,
        "apply_storage_expiry",
        apply(json!({"now_at": START + 200})),
    )
    .await;
    parity
        .exec(&format!(
            "UPDATE upload_files SET file_size_bytes = 1 WHERE user_id = '{USER}'"
        ))
        .await;
    run.call(
        "within_free_storage",
        200,
        "apply_storage_expiry",
        apply(json!({})),
    )
    .await;
    parity
        .exec(&format!(
            "UPDATE upload_files SET file_size_bytes = 700000000 WHERE user_id = '{USER}';
             UPDATE storage_billing_periods SET state = 'paid' WHERE id = '{PERIOD}'"
        ))
        .await;
    run.call(
        "warned_debt_changed",
        200,
        "apply_storage_expiry",
        apply(json!({})),
    )
    .await;
    parity
        .exec(&format!(
            "UPDATE storage_billing_periods SET state = 'unpaid' WHERE id = '{PERIOD}';
             INSERT INTO storage_replication_jobs (id, idempotency_key, logical_bucket, object_key,
                 generation, state, desired_regions, region_states, active_region)
               VALUES ('7a1c0000-0000-4000-8000-0000005b0131', 'job-expiry-a', 'chatfiles',
                 'user-a/original.bin', 1, 'running', '[]', '{{}}', 'eu')"
        ))
        .await;
    run.call(
        "object_writer_active",
        200,
        "apply_storage_expiry",
        apply(json!({})),
    )
    .await;
    parity
        .exec(
            "DELETE FROM storage_replication_jobs WHERE object_key LIKE 'user-a/%';
             INSERT INTO storage_deletion_tombstones (id, idempotency_key, logical_bucket, object_key, state)
               VALUES ('7a1c0000-0000-4000-8000-0000005b0141',
                 encode(sha256(convert_to('chatfiles', 'UTF8') || '\\x00'::bytea
                   || convert_to('user-a/original.bin', 'UTF8')), 'hex'),
                 'chatfiles', 'user-a/original.bin', 'pending')",
        )
        .await;
    run.call(
        "object_already_tombstoned",
        200,
        "apply_storage_expiry",
        apply(json!({})),
    )
    .await;
    parity
        .exec("DELETE FROM storage_deletion_tombstones WHERE object_key LIKE 'user-a/%'")
        .await;
    // A finished job adds its generation and regions to the tombstone.
    parity
        .exec(
            "INSERT INTO storage_replication_jobs (id, idempotency_key, logical_bucket, object_key,
                 generation, state, desired_regions, region_states, active_region)
               VALUES ('7a1c0000-0000-4000-8000-0000005b0132', 'job-expiry-a2', 'chatfiles',
                 'user-a/preview.bin', 2, 'verified', '[\"eu\", \"ap\"]', '{\"ap\": \"verified\"}', 'eu')",
        )
        .await;
    run.call("applied", 200, "apply_storage_expiry", apply(json!({})))
        .await;
    run.call("replayed", 200, "apply_storage_expiry", apply(json!({})))
        .await;
    let rows = personal_rows(parity).await;
    clean_personal(parity).await;
    Outcome {
        calls: run.calls,
        rows,
    }
}

fn team(extra: Value) -> Value {
    let mut body = json!({"protocol_version": 1, "hashed_team_id": TEAM});
    for (key, value) in extra.as_object().into_iter().flatten() {
        body[key] = value.clone();
    }
    body
}

async fn clean_team(parity: &Parity) {
    parity
        .exec(&format!(
            "DELETE FROM team_storage_billing_warning_units WHERE hashed_team_id = '{TEAM}';
             DELETE FROM team_storage_billing_periods WHERE hashed_team_id = '{TEAM}';
             DELETE FROM team_storage_billing_owner_state WHERE id = '{TEAM}';
             DELETE FROM teams WHERE hashed_team_id = '{TEAM}';
             DELETE FROM team_memberships WHERE hashed_team_id = '{TEAM}';
             DELETE FROM team_credit_accounts WHERE hashed_team_id = '{TEAM}';
             DELETE FROM directus_users WHERE id = '{TEAM_USER}';"
        ))
        .await;
}

async fn seed_team(parity: &Parity) {
    clean_team(parity).await;
    parity
        .exec(&format!(
            "INSERT INTO teams (id, team_id, hashed_team_id, status)
               VALUES (gen_random_uuid(), 'parity-team-83', '{TEAM}', 'active');
             INSERT INTO directus_users (id) VALUES ('{TEAM_USER}');
             INSERT INTO team_memberships (id, hashed_team_id, hashed_user_id, status, role)
               VALUES (gen_random_uuid(), '{TEAM}', encode(digest('{TEAM_USER}', 'sha256'), 'hex'),
                 'active', 'owner');
             INSERT INTO team_credit_accounts (id, hashed_team_id, encrypted_balance, balance_credits,
                 version, updated_at) VALUES ('7a1c0000-0000-4000-8000-0000005b01ac', '{TEAM}', 'x', 0, 1, 0);
             INSERT INTO team_storage_billing_owner_state (id, owner_kind, hashed_team_id, episode_id,
                 warning_count, warned_recipient_hashes, updated_at)
               VALUES ('{TEAM}', 'team', '{TEAM}', '{EPISODE}', 0,
                 json_build_array(encode(digest('{TEAM_USER}', 'sha256'), 'hex')), now());"
        ))
        .await;
}

async fn team_rows(parity: &Parity) -> Vec<Vec<Value>> {
    let queries = [
        format!(
            "SELECT episode_id, warning_count, selection_hash, warned_period_ids::jsonb AS warned_period_ids,
                    expiry_audit::jsonb AS expiry_audit
             FROM team_storage_billing_owner_state WHERE id = '{TEAM}'"
        ),
        format!(
            "SELECT id, state, waived_episode_id FROM team_storage_billing_periods
             WHERE hashed_team_id = '{TEAM}' ORDER BY id"
        ),
        format!(
            "SELECT unit_id FROM team_storage_billing_warning_units WHERE hashed_team_id = '{TEAM}'
             ORDER BY unit_id"
        ),
    ];
    let mut rows = Vec::new();
    for query in &queries {
        rows.push(parity.rows(query).await);
    }
    rows
}

async fn team_flow(parity: &Parity, rust: bool) -> Outcome {
    seed_team(parity).await;
    let mut run = Runner::new(parity, rust);
    let freeze = team(json!({"episode_id": EPISODE, "now_at": START}));
    run.call(
        "episode_mismatch",
        409,
        "freeze_team_storage_warning_units",
        team(json!({"episode_id": OTHER_EPISODE, "now_at": START})),
    )
    .await;
    run.call(
        "no_periods",
        200,
        "freeze_team_storage_warning_units",
        freeze.clone(),
    )
    .await;
    parity
        .exec(&format!(
            "INSERT INTO team_storage_billing_periods (id, owner_kind, hashed_team_id, period_start_at,
                 measured_bytes, credits_due, free_bytes, credits_per_gib, policy_version, source_version,
                 category_bytes, charge_id, state, created_at)
               VALUES ('{TEAM_PERIOD}', 'team', '{TEAM}', {start}, '2147483648', 3, '1073741824', 3,
                 'team-storage-1gb-3credits-week-v1', 'logical-s3-v1', '{{\"chat_pages\":2147483648}}',
                 'team-storage:{TEAM}:expiry', 'unpaid', to_timestamp({created}) AT TIME ZONE 'UTC')",
            start = START - 5 * WEEK,
            created = START - 1000
        ))
        .await;
    run.call(
        "within_free_storage",
        200,
        "freeze_team_storage_warning_units",
        freeze.clone(),
    )
    .await;
    parity
        .exec(&format!(
            "UPDATE team_storage_billing_periods SET source_version = 'legacy-upload-files-v1'
             WHERE id = '{TEAM_PERIOD}'"
        ))
        .await;
    run.call(
        "mixed_storage_policy",
        200,
        "freeze_team_storage_warning_units",
        freeze.clone(),
    )
    .await;
    parity
        .exec(&format!(
            "UPDATE team_storage_billing_periods SET source_version = 'logical-s3-v1'
             WHERE id = '{TEAM_PERIOD}';
             UPDATE team_storage_billing_owner_state SET warned_recipient_hashes = json_build_array('x')
             WHERE id = '{TEAM}'"
        ))
        .await;
    run.call(
        "team_recipients_changed",
        200,
        "freeze_team_storage_warning_units",
        freeze,
    )
    .await;
    let apply = |extra: Value| {
        let mut body = team(json!({
            "episode_id": EPISODE, "expected_version": 1, "now_at": START + 100,
            "regions": ["eu"]
        }));
        for (key, value) in extra.as_object().into_iter().flatten() {
            body[key] = value.clone();
        }
        body
    };
    run.call(
        "bad_regions",
        400,
        "apply_team_storage_expiry",
        apply(json!({"regions": ["Eu"]})),
    )
    .await;
    run.call(
        "episode_mismatch",
        409,
        "apply_team_storage_expiry",
        apply(json!({"episode_id": OTHER_EPISODE})),
    )
    .await;
    run.call(
        "stale_version",
        409,
        "apply_team_storage_expiry",
        apply(json!({"expected_version": 2})),
    )
    .await;
    run.call(
        "warning_gate",
        200,
        "apply_team_storage_expiry",
        apply(json!({})),
    )
    .await;
    parity
        .exec(&format!(
            "UPDATE team_storage_billing_owner_state SET expiry_audit = json_build_object(
                 'applied', true, 'held', false, 'episode_id', '{OTHER_EPISODE}', 'applied_at', {START})
             WHERE id = '{TEAM}'"
        ))
        .await;
    run.call(
        "audit_of_other_episode_is_ignored",
        200,
        "apply_team_storage_expiry",
        apply(json!({})),
    )
    .await;
    parity
        .exec(&format!(
            "UPDATE team_storage_billing_owner_state SET expiry_audit = json_build_object(
                 'applied', true, 'held', false, 'episode_id', '{EPISODE}', 'applied_at', {START})
             WHERE id = '{TEAM}'"
        ))
        .await;
    run.call(
        "idempotent_audit",
        200,
        "apply_team_storage_expiry",
        apply(json!({})),
    )
    .await;
    let rows = team_rows(parity).await;
    clean_team(parity).await;
    Outcome {
        calls: run.calls,
        rows,
    }
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn personal_freeze_and_list_units_match_the_extension() {
    let parity = Parity::connect().await;
    compare(&parity, freeze_flow).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn personal_storage_expiry_matches_the_extension() {
    let parity = Parity::connect().await;
    compare(&parity, apply_flow).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn team_freeze_and_apply_refusals_match_the_extension() {
    let parity = Parity::connect().await;
    compare(&parity, team_flow).await;
}
