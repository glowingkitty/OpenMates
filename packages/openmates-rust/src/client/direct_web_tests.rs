//! Web-core Direct-chat keys: enrolment, sealing, opening and upgrade steps
//! over a raw-master capability (the browser's opaque port shares the format).
use super::*;

fn master(byte: u8) -> MasterCapability {
    MasterCapability::from_browser_raw(Zeroizing::new([byte; 32]))
}

/// Enrol an account the way the Worker does and return its server record.
async fn enrolled(byte: u8, with_pq: bool) -> (Value, DirectChatKeys) {
    let m = master(byte);
    let bodies = DirectChatKeys::enrolment_bodies(None, &m).await.unwrap();
    let mut record = bodies["identity"].clone();
    assert!(record.is_object());
    if with_pq {
        for (k, v) in bodies["pq"].as_object().unwrap() {
            record[k] = v.clone();
        }
    }
    let keys = DirectChatKeys::recover(&record, &m, &format!("account-{byte}"))
        .await
        .unwrap();
    (record, keys)
}

fn member(record: &Value) -> Value {
    json!({"key_id":record["key_id"],"public_key":record["public_key"],
        "pq_key_id":record["pq_key_id"],"pq_public_key":record["pq_public_key"]})
}

fn row(team: &str, chat: &str, a: &str, b: &str, envelope: &Value) -> Value {
    json!({"id":chat,"chat_visibility":"direct","team_id":team,
        "participant_user_hashes":[a,b],
        "encrypted_chat_key":envelope["encrypted_chat_key"],
        "encrypted_chat_key_v2":envelope.get("encrypted_chat_key_v2").cloned().unwrap_or(Value::Null)})
}

#[tokio::test]
async fn enrolment_is_idempotent_and_recovers_both_keys() {
    let (record, keys) = enrolled(3, true).await;
    assert!(keys.pq_key_id().is_some());
    let again = DirectChatKeys::enrolment_bodies(Some(&record), &master(3))
        .await
        .unwrap();
    assert!(again["identity"].is_null() && again["pq"].is_null());
    let partial = DirectChatKeys::enrolment_bodies(Some(&json!({"key_id":"x"})), &master(3))
        .await
        .unwrap();
    assert!(partial["identity"].is_null() && partial["pq"].is_object());
    // Another master cannot unlock the same record.
    assert!(
        DirectChatKeys::recover(&record, &master(4), "account-3")
            .await
            .is_err()
    );
}

#[tokio::test]
async fn new_chat_writes_v1_and_v2_that_both_participants_open() {
    let (_, alice) = enrolled(1, true).await;
    let (bob_record, bob) = enrolled(2, true).await;
    let sealed = alice
        .seal_new_chat("team-1", &bob.own_hash(), &member(&bob_record))
        .unwrap();
    let envelopes = &sealed.body["participant_key_envelopes"];
    let a_row = row(
        "team-1",
        &sealed.chat_id,
        &alice.own_hash(),
        &bob.own_hash(),
        &envelopes[alice.own_hash()],
    );
    let b_row = row(
        "team-1",
        &sealed.chat_id,
        &alice.own_hash(),
        &bob.own_hash(),
        &envelopes[bob.own_hash()],
    );
    assert!(
        a_row["encrypted_chat_key_v2"].is_string() && b_row["encrypted_chat_key_v2"].is_string()
    );
    assert_eq!(
        *alice.open_chat_key("team-1", &a_row).unwrap(),
        *sealed.chat_key
    );
    assert_eq!(
        *bob.open_chat_key("team-1", &b_row).unwrap(),
        *sealed.chat_key
    );
    alice
        .verify_created("team-1", &sealed.chat_id, &a_row, &sealed.chat_key)
        .unwrap();
    let v2 = a_row["encrypted_chat_key_v2"].as_str().unwrap();
    let v1 = a_row["encrypted_chat_key"].as_str().unwrap();
    assert_eq!(
        *alice.open_envelope("team-1", &sealed.chat_id, v2).unwrap(),
        *sealed.chat_key
    );
    assert_eq!(
        *alice.open_envelope("team-1", &sealed.chat_id, v1).unwrap(),
        *sealed.chat_key
    );
    assert!(alice.open_envelope("team-2", &sealed.chat_id, v2).is_err());
    assert!(alice.open_envelope("team-1", &sealed.chat_id, "x").is_err());
    assert!(alice.open_chat_key("other-team", &a_row).is_err());
    assert!(bob.open_chat_key("team-1", &a_row).is_err());
    assert!(
        alice
            .seal_new_chat("team-1", &alice.own_hash(), &member(&bob_record))
            .is_err()
    );
}

#[tokio::test]
async fn recipient_without_pq_key_gets_v1_only_and_identity_without_pq_opens_v1() {
    let (_, alice) = enrolled(1, false).await;
    let (bob_record, bob) = enrolled(2, false).await;
    let sealed = alice
        .seal_new_chat("team-1", &bob.own_hash(), &member(&bob_record))
        .unwrap();
    let slot = &sealed.body["participant_key_envelopes"][bob.own_hash()];
    assert!(slot.get("encrypted_chat_key_v2").is_none());
    let b_row = row(
        "team-1",
        &sealed.chat_id,
        &alice.own_hash(),
        &bob.own_hash(),
        slot,
    );
    assert_eq!(
        *bob.open_chat_key("team-1", &b_row).unwrap(),
        *sealed.chat_key
    );
}

#[tokio::test]
async fn upgrade_seals_v2_from_v1_and_verifies_equal_keys() {
    let m = master(1);
    let (mut record, alice_v1) = enrolled(1, false).await;
    let (bob_record, bob) = enrolled(2, false).await;
    let sealed = alice_v1
        .seal_new_chat("team-1", &bob.own_hash(), &member(&bob_record))
        .unwrap();
    let v1_row = row(
        "team-1",
        &sealed.chat_id,
        &alice_v1.own_hash(),
        &bob.own_hash(),
        &sealed.body["participant_key_envelopes"][alice_v1.own_hash()],
    );
    assert_eq!(
        alice_v1.plan_upgrade("team-1", &v1_row).unwrap(),
        UpgradePlan::Done
    );
    // The same account enrols X-Wing later; its record gains the pq fields.
    let bodies = DirectChatKeys::enrolment_bodies(Some(&record), &m)
        .await
        .unwrap();
    assert!(bodies["identity"].is_null());
    for (k, v) in bodies["pq"].as_object().unwrap() {
        record[k] = v.clone();
    }
    let alice = DirectChatKeys::recover(&record, &m, "account-1")
        .await
        .unwrap();
    let UpgradePlan::Seal {
        chat_id,
        own_hash,
        body,
    } = alice.plan_upgrade("team-1", &v1_row).unwrap()
    else {
        panic!("expected a seal step");
    };
    assert_eq!(
        (chat_id.as_str(), own_hash.as_str()),
        (sealed.chat_id.as_str(), alice.own_hash().as_str())
    );
    let mut v2_row = v1_row.clone();
    v2_row["encrypted_chat_key_v2"] = body["encrypted_chat_key_v2"].clone();
    alice.verify_upgrade("team-1", &v1_row, &v2_row).unwrap();
    assert_eq!(
        *alice.open_chat_key("team-1", &v2_row).unwrap(),
        *sealed.chat_key
    );
    assert!(matches!(
        alice.plan_upgrade("team-1", &v2_row).unwrap(),
        UpgradePlan::Confirm { .. }
    ));
    // A v2 copy of another chat key must never be confirmed.
    let other = alice
        .seal_new_chat("team-1", &bob.own_hash(), &member(&bob_record))
        .unwrap();
    let wrong = row(
        "team-1",
        &sealed.chat_id,
        &alice.own_hash(),
        &bob.own_hash(),
        &other.body["participant_key_envelopes"][alice.own_hash()],
    );
    assert!(alice.verify_upgrade("team-1", &v1_row, &wrong).is_err());
}
