//! Output producer operations: Rust matches the pinned extension on request refusals,
//! unknown intents, blocked classification and the empty reconcile page.

use serde_json::{Value, json};

use sha2::{Digest, Sha256};

use crate::support::{Parity, assert_same};

const OWNER: &str = "3333333333333333333333333333333333333333333333333333333333333333";
const TASK: &str = "7a1c0000-0000-4000-8000-0000000000a1";
const CHAT: &str = "7a1c0000-0000-4000-8000-0000000000a2";
const ACTOR: &str = "7a1c0000-0000-4000-8000-0000000000a3";
const BINDING: &str = "4444444444444444444444444444444444444444444444444444444444444444";
const TOKEN: &str = "OPENMATES_DATA_CHAT_RECOVERY_PRODUCERS_TOKEN";

async fn verify(parity: &Parity, operation: &str, data: Value, status: u16) {
    let legacy = parity
        .directus(
            "/chat-recovery-transaction",
            &json!({"operation": operation, "data": data}),
        )
        .await;
    let rust = parity
        .rust(
            &format!("/internal/v1/chat-recovery-producers/{operation}"),
            TOKEN,
            &data,
        )
        .await;
    assert_same(operation, &legacy, &rust, status);
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn producer_requests_without_state_match_the_extension() {
    let parity = Parity::connect().await;
    let task = json!({"protocol_version": 1, "task_uuid": TASK, "task_name": "apps.example.tasks.run", "kwargs_binding": BINDING});
    verify(&parity, "resolve_output_producer", task.clone(), 404).await;
    verify(
        &parity,
        "claim_authorized_direct_producer",
        task.clone(),
        404,
    )
    .await;
    verify(&parity, "verify_claimed_output_producer", task.clone(), 404).await;
    let mut bad = task.clone();
    bad["kwargs_binding"] = json!("short");
    verify(&parity, "resolve_output_producer", bad, 400).await;
    let mut stale = task.clone();
    stale["protocol_version"] = json!(2);
    verify(&parity, "resolve_output_producer", stale, 426).await;
    verify(
        &parity,
        "register_authorized_rerender",
        json!({"protocol_version": 1, "task_uuid": TASK, "task_name": "apps.example.tasks.run"}),
        400,
    )
    .await;
    verify(
        &parity,
        "verify_volatile_output_actor",
        json!({"protocol_version": 1, "actor_user_id": ACTOR, "hashed_user_id": OWNER, "target_chat_id": CHAT, "hashed_team_id": null}),
        404,
    )
    .await;
    verify(
        &parity,
        "classify_untagged_output_producer",
        json!({"protocol_version": 1, "task_uuid": TASK, "task_name": "apps.example.tasks.run", "hashed_user_id": OWNER, "target_chat_id": CHAT, "primary_message_id": "message-1"}),
        200,
    )
    .await;
    verify(
        &parity,
        "reconcile_authorized_direct_completions",
        json!({"protocol_version": 1, "limit": 10, "after_id": null}),
        200,
    )
    .await;
    verify(
        &parity,
        "reconcile_authorized_direct_completions",
        json!({"protocol_version": 1, "limit": 101, "after_id": null}),
        400,
    )
    .await;
    verify(
        &parity,
        "get_producer_output",
        json!({"protocol_version": 1, "producer_intent_id": TASK, "task_name": "apps.example.tasks.run", "kwargs_binding": BINDING, "ordinal": 0, "hashed_message_id": null}),
        404,
    )
    .await;
}

const ACTOR_USER: &str = "7a1c0000-0000-4000-8000-0000000d0001";
const P_CHAT: &str = "7a1c0000-0000-4000-8000-0000000d0002";
const P_TURN: &str = "7a1c0000-0000-4000-8000-0000000d0003";
const P_PREFLIGHT: &str = "7a1c0000-0000-4000-8000-0000000d0004";
const P_INFERENCE: &str = "7a1c0000-0000-4000-8000-0000000d0005";
const P_EMBED: &str = "7a1c0000-0000-4000-8000-0000000d0006";
const P_CHILD: &str = "7a1c0000-0000-4000-8000-0000000d0007";
const P_MESSAGE: &str = "parity-producers-message";
const T_PRODUCER: &str = "7a1c0000-0000-4000-8000-0000000d0101";
const T_LEGACY: &str = "7a1c0000-0000-4000-8000-0000000d0102";
const T_DIRECT: &str = "7a1c0000-0000-4000-8000-0000000d0103";
const TASK_NAME: &str = "apps.example.tasks.run";
const FAR_FUTURE: &str = "2099-01-01T00:00:00.000Z";

fn owner() -> String {
    Sha256::digest(ACTOR_USER.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The extension derives the identity as sha256 of `actor:root chat:root user message`.
fn legacy_identity() -> String {
    Sha256::digest(format!("{ACTOR_USER}:{P_CHAT}:{P_MESSAGE}").as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Resets producer rows, the chat, a RUNNING preflight, the actor and the protocol singleton.
/// `lifecycle` is the raw JSON text of the singleton's `legacy_task_lifecycle`.
async fn reset(parity: &Parity, lifecycle: &str) {
    let owner = owner();
    let identity = legacy_identity();
    let active = if lifecycle.contains(&identity) {
        format!("[\"{identity}\"]")
    } else {
        "[]".to_owned()
    };
    let in_flight = i32::from(active != "[]");
    parity
        .exec(&format!(
            "DELETE FROM chat_recovery_output_producer_children WHERE producer_intent_id = '{T_PRODUCER}';
             DELETE FROM chat_recovery_output_producers WHERE id = '{T_PRODUCER}';
             DELETE FROM chat_recovery_legacy_output_producers WHERE id = '{T_LEGACY}';
             DELETE FROM chat_recovery_authorized_direct_skills WHERE id = '{T_DIRECT}';
             DELETE FROM messages WHERE chat_id = '{P_CHAT}';
             DELETE FROM chat_turn_preflights WHERE id = '{P_PREFLIGHT}';
             DELETE FROM chats WHERE id = '{P_CHAT}';
             DELETE FROM directus_users WHERE id = '{ACTOR_USER}';
             INSERT INTO directus_users (id, status) VALUES ('{ACTOR_USER}', 'active');
             INSERT INTO chats (id, hashed_user_id, messages_v) VALUES ('{P_CHAT}', '{owner}', 1);
             INSERT INTO chat_turn_preflights (id, hashed_user_id, chat_id, turn_id, user_message_id, device_hash,
                 chat_key_version, wrapped_chat_key, recovery_public_key, encrypted_user_digest, inference_commitment,
                 commitment_version, expected_messages_v, committed_messages_v, state, inference_task_id,
                 prepared_at, running_at, expires_at)
               VALUES ('{P_PREFLIGHT}', '{owner}', '{P_CHAT}', '{P_TURN}', '{P_MESSAGE}', 'device', 1, 'wrapped',
                 'recovery-public-key', 'digest', 'commitment', 1, 0, 1, 'RUNNING', '{P_INFERENCE}',
                 now(), now(), now() + interval '1 day');
             INSERT INTO messages (id, client_message_id, chat_id, hashed_user_id, encrypted_content, role, created_at)
               VALUES (gen_random_uuid(), '{P_MESSAGE}', '{P_CHAT}', '{owner}', 'OMMSG.user', 'user', 1700000000);
             INSERT INTO chat_recovery_protocol_state (id, protocol_epoch, sends_paused, legacy_in_flight,
                 active_legacy_tasks, legacy_task_lifecycle)
               VALUES ('chat-recovery', 0, false, {in_flight}, '{active}', '{lifecycle}')
               ON CONFLICT (id) DO UPDATE SET protocol_epoch = 0, sends_paused = false, legacy_in_flight = {in_flight},
                 active_legacy_tasks = '{active}', legacy_task_lifecycle = '{lifecycle}';"
        ))
        .await;
}

/// Removes the fixture and returns the singleton to its empty state.
async fn clear(parity: &Parity) {
    reset(parity, "[]").await;
    parity
        .exec(&format!(
            "DELETE FROM messages WHERE chat_id = '{P_CHAT}';
             DELETE FROM chat_turn_preflights WHERE id = '{P_PREFLIGHT}';
             DELETE FROM chats WHERE id = '{P_CHAT}';
             DELETE FROM directus_users WHERE id = '{ACTOR_USER}';
             DELETE FROM chat_recovery_output_producers WHERE id = '{T_PRODUCER}';
             DELETE FROM chat_recovery_legacy_output_producers WHERE id = '{T_LEGACY}';
             DELETE FROM chat_recovery_authorized_direct_skills WHERE id = '{T_DIRECT}';
             DELETE FROM chat_recovery_output_producer_children WHERE producer_intent_id = '{T_PRODUCER}';"
        ))
        .await;
}

const STRIPPED: &str = "ARRAY['registered_at','started_at','completed_at','expires_at','registration_closed_at','invalidated_at']";

async fn state(parity: &Parity) -> Value {
    let table = |name: &str, id: &str| {
        format!(
            "SELECT to_jsonb(p) - {STRIPPED} AS row, p.registered_at IS NOT NULL AS registered,
                    to_jsonb(p) ->> 'started_at' IS NOT NULL AS started,
                    to_jsonb(p) ->> 'completed_at' IS NOT NULL AS completed,
                    to_jsonb(p) ->> 'registration_closed_at' IS NOT NULL AS closed
             FROM {name} p WHERE p.id = '{id}'"
        )
    };
    json!({
        "producers": parity.rows(&table("chat_recovery_output_producers", T_PRODUCER)).await,
        "children": parity.rows(&format!("SELECT ordinal, subject_id, output_kind, output_version FROM chat_recovery_output_producer_children WHERE producer_intent_id = '{T_PRODUCER}' ORDER BY ordinal")).await,
        "legacy": parity.rows(&table("chat_recovery_legacy_output_producers", T_LEGACY)).await,
        "direct": parity.rows(&table("chat_recovery_authorized_direct_skills", T_DIRECT)).await,
    })
}

/// Runs `steps` against the extension and Rust from the same fixture; replies and rows must match.
async fn flow(parity: &Parity, name: &str, lifecycle: &str, steps: &[(&str, Value, u16)]) {
    reset(parity, lifecycle).await;
    let mut expected = Vec::new();
    for (operation, data, _) in steps {
        expected.push(
            parity
                .directus(
                    "/chat-recovery-transaction",
                    &json!({"operation": operation, "data": data}),
                )
                .await,
        );
    }
    let legacy_state = state(parity).await;
    reset(parity, lifecycle).await;
    for (index, (operation, data, status)) in steps.iter().enumerate() {
        let actual = parity
            .rust(
                &format!("/internal/v1/chat-recovery-producers/{operation}"),
                TOKEN,
                data,
            )
            .await;
        assert_same(
            &format!("{name} {operation} step {index}"),
            &expected[index],
            &actual,
            *status,
        );
    }
    assert_eq!(legacy_state, state(parity).await, "{name}: rows differ");
}

fn task(uuid: &str) -> Value {
    json!({"protocol_version": 1, "task_uuid": uuid, "task_name": TASK_NAME, "kwargs_binding": BINDING})
}

fn with(mut base: Value, extra: Value) -> Value {
    if let (Some(target), Some(fields)) = (base.as_object_mut(), extra.as_object()) {
        target.extend(fields.clone());
    }
    base
}

fn running(identity: &str) -> String {
    format!(
        "[{{\"task_identity\":\"{identity}\",\"state\":\"RUNNING\",\"expires_at\":\"{FAR_FUTURE}\"}}]"
    )
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn output_producer_lifecycle_matches_the_extension() {
    let parity = Parity::connect().await;
    let register = with(
        task(T_PRODUCER),
        json!({"hashed_user_id": owner(), "root_chat_id": P_CHAT, "target_chat_id": P_CHAT, "turn_id": P_TURN,
               "preflight_id": P_PREFLIGHT, "inference_task_id": P_INFERENCE, "chat_key_version": 1,
               "primary_embed_id": P_EMBED, "primary_message_id": P_MESSAGE, "primary_output_kind": "embed",
               "primary_output_version": 1, "max_children": 2}),
    );
    let producer = |extra: Value| {
        with(
            json!({"protocol_version": 1, "producer_intent_id": T_PRODUCER, "task_name": TASK_NAME, "kwargs_binding": BINDING}),
            extra,
        )
    };
    let manifest = json!([{"subject_id": P_CHILD, "output_kind": "embed", "output_version": 1}]);
    flow(
        &parity,
        "producer",
        "[]",
        &[
            ("register_output_producer", register.clone(), 200),
            ("register_output_producer", register, 200),
            ("resolve_output_producer", task(T_PRODUCER), 200),
            ("verify_claimed_output_producer", task(T_PRODUCER), 404),
            (
                "register_output_producer_child",
                producer(json!({"ordinal": 1, "subject_id": P_CHILD, "output_kind": "embed", "output_version": 1})),
                200,
            ),
            (
                "register_output_producer_child",
                producer(json!({"ordinal": 1, "subject_id": P_CHILD, "output_kind": "embed", "output_version": 1})),
                200,
            ),
            // No sealed outputs exist yet, so the extension refuses the close (producer_manifest_unsealed).
            (
                "close_output_producer",
                producer(json!({"expected_children": manifest})),
                409,
            ),
            ("resolve_output_producer", task(T_PRODUCER), 200),
            (
                "classify_untagged_output_producer",
                json!({"protocol_version": 1, "task_uuid": T_PRODUCER, "task_name": TASK_NAME, "hashed_user_id": owner(),
                       "target_chat_id": P_CHAT, "primary_message_id": P_MESSAGE}),
                200,
            ),
            (
                "get_producer_output",
                producer(json!({"ordinal": 0, "hashed_message_id": null})),
                200,
            ),
        ],
    )
    .await;
    clear(&parity).await;
}

#[tokio::test]
#[ignore = "needs the parity workflow's Directus, data layer and fixture database"]
async fn legacy_and_direct_producers_match_the_extension() {
    let parity = Parity::connect().await;
    let identity = legacy_identity();
    let legacy = with(
        task(T_LEGACY),
        json!({"actor_user_id": ACTOR_USER, "hashed_user_id": owner(), "legacy_task_identity": identity,
               "root_chat_id": P_CHAT, "target_chat_id": P_CHAT, "root_turn_id": P_TURN,
               "root_user_message_id": P_MESSAGE, "primary_message_id": P_MESSAGE, "primary_embed_id": P_EMBED}),
    );
    flow(
        &parity,
        "legacy producer",
        &running(&identity),
        &[
            ("register_legacy_output_producer", legacy.clone(), 200),
            ("register_legacy_output_producer", legacy.clone(), 200),
            ("verify_claimed_output_producer", task(T_LEGACY), 200),
            ("claim_authorized_direct_producer", task(T_LEGACY), 200),
            ("claim_authorized_direct_producer", task(T_LEGACY), 200),
            ("verify_claimed_output_producer", task(T_LEGACY), 200),
        ],
    )
    .await;
    // Malformed protocol state: an unknown lifecycle field and a bad admission both refuse
    // with the extension's cutover_state_corrupt (500), as does an unlisted RUNNING record.
    let extra_field = format!(
        "[{{\"task_identity\":\"{identity}\",\"state\":\"RUNNING\",\"expires_at\":\"{FAR_FUTURE}\",\"unknown\":1}}]"
    );
    let bad_admission = format!(
        "[{{\"task_identity\":\"{identity}\",\"state\":\"RUNNING\",\"expires_at\":\"{FAR_FUTURE}\",\"admission\":{{\"chat_id\":\"x\"}}}}]"
    );
    let bad_expiry = format!(
        "[{{\"task_identity\":\"{identity}\",\"state\":\"RUNNING\",\"expires_at\":\"not a date\"}}]"
    );
    for (name, lifecycle) in [
        ("unknown lifecycle field", extra_field),
        ("malformed admission", bad_admission),
        ("unparsable expiry", bad_expiry),
    ] {
        flow(
            &parity,
            name,
            &lifecycle,
            &[("register_legacy_output_producer", legacy.clone(), 500)],
        )
        .await;
    }

    let direct = with(
        task(T_DIRECT),
        json!({"actor_user_id": ACTOR_USER, "hashed_user_id": owner(), "hashed_team_id": null,
               "target_chat_id": P_CHAT, "primary_message_id": P_MESSAGE, "primary_embed_id": P_EMBED}),
    );
    flow(
        &parity,
        "direct skill",
        "[]",
        &[
            ("register_authorized_direct_skill", direct.clone(), 200),
            ("register_authorized_direct_skill", direct, 200),
            ("claim_authorized_direct_producer", task(T_DIRECT), 200),
            ("verify_claimed_output_producer", task(T_DIRECT), 200),
            (
                "complete_authorized_direct_skill",
                with(task(T_DIRECT), json!({"completion": "failed"})),
                200,
            ),
            (
                "reconcile_authorized_direct_completions",
                json!({"protocol_version": 1, "limit": 10, "after_id": null}),
                200,
            ),
        ],
    )
    .await;
    flow(
        &parity,
        "volatile actor",
        "[]",
        &[(
            "verify_volatile_output_actor",
            json!({"protocol_version": 1, "actor_user_id": ACTOR_USER, "hashed_user_id": owner(),
                   "target_chat_id": P_CHAT, "hashed_team_id": null}),
            200,
        )],
    )
    .await;
    clear(&parity).await;
}
