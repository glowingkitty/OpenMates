//! Worker-side checks of the Direct-chat unit with a non-extractable master
//! CryptoKey (isolated WASM CI; the runner is configured in browser_crypto_tests).
use super::*;
use wasm_bindgen_futures::JsFuture;
use wasm_bindgen_test::*;

#[wasm_bindgen::prelude::wasm_bindgen(inline_js = "
export async function directMasterKey(byte) {
  const raw = new Uint8Array(32).fill(byte);
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt','decrypt']);
}
")]
extern "C" {
    #[wasm_bindgen::prelude::wasm_bindgen(js_name = directMasterKey)]
    fn direct_master_key(byte: u8) -> js_sys::Promise;
}

async fn master(byte: u8) -> CryptoKey {
    JsFuture::from(direct_master_key(byte))
        .await
        .unwrap()
        .unchecked_into()
}

async fn enrolled(byte: u8) -> (Value, WebDirectChat) {
    let bodies: Value = serde_json::from_str(
        &WebDirectChat::enrolment_bodies(master(byte).await, None)
            .await
            .unwrap(),
    )
    .unwrap();
    let mut record = bodies["identity"].clone();
    for (key, value) in bodies["pq"].as_object().unwrap() {
        record[key] = value.clone();
    }
    let chat = WebDirectChat::open(
        master(byte).await,
        format!("account-{byte}"),
        record.to_string(),
    )
    .await
    .unwrap();
    (record, chat)
}

#[wasm_bindgen_test(async)]
async fn enrolment_open_seal_and_open_round_trip_through_the_worker_unit() {
    let (_, alice) = enrolled(1).await;
    let (bob_record, bob) = enrolled(2).await;
    assert!(alice.pq_key_id().is_some());
    let again = WebDirectChat::enrolment_bodies(master(1).await, Some(bob_record.to_string()))
        .await
        .unwrap();
    assert!(again.contains("\"identity\":null") || again.contains("\"identity\": null"));
    let recipient = json!({"key_id":bob_record["key_id"],"public_key":bob_record["public_key"],
        "pq_key_id":bob_record["pq_key_id"],"pq_public_key":bob_record["pq_public_key"]});
    let sealed = alice
        .seal_new_chat("team-1", &bob.own_hash(), &recipient.to_string())
        .unwrap();
    let body: Value = serde_json::from_str(&sealed.body_json()).unwrap();
    let slot = &body["participant_key_envelopes"][bob.own_hash()];
    assert!(
        slot["encrypted_chat_key"]
            .as_str()
            .unwrap()
            .starts_with("OMDM1.")
    );
    assert!(
        slot["encrypted_chat_key_v2"]
            .as_str()
            .unwrap()
            .starts_with("OMDM2.")
    );
    let row = json!({"id":sealed.chat_id(),"chat_visibility":"direct","team_id":"team-1",
        "participant_user_hashes":[alice.own_hash(), bob.own_hash()],
        "encrypted_chat_key":slot["encrypted_chat_key"],
        "encrypted_chat_key_v2":slot["encrypted_chat_key_v2"]});
    assert_eq!(
        bob.open_chat_key("team-1", &row.to_string()).unwrap(),
        sealed.chat_key()
    );
    assert_eq!(
        bob.open_envelope(
            "team-1",
            &sealed.chat_id(),
            slot["encrypted_chat_key_v2"].as_str().unwrap()
        )
        .unwrap(),
        sealed.chat_key()
    );
    assert!(bob.open_chat_key("team-2", &row.to_string()).is_err());
    assert!(alice.open_chat_key("team-1", &row.to_string()).is_err());
}
