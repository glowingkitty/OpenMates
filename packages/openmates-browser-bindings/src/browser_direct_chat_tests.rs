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

fn now_ms() -> f64 {
    let performance = js_sys::Reflect::get(&js_sys::global(), &"performance".into()).unwrap();
    let now: js_sys::Function = js_sys::Reflect::get(&performance, &"now".into())
        .unwrap()
        .unchecked_into();
    now.call0(&performance).unwrap().as_f64().unwrap()
}

/// Mean milliseconds of `step` over 20 iterations, as a `PQ_WASM` line.
async fn mean_ms<F, Fut>(name: &str, mut step: F) -> f64
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    step().await; // warm-up
    let start = now_ms();
    for _ in 0..20 {
        step().await;
    }
    let mean = (now_ms() - start) / 20.0;
    println!("PQ_WASM step={name} mean_ms={mean:.3} n=20");
    mean
}

/// Post-quantum cost inside the Worker's wasm: X-Wing keygen, OMDM2 seal and
/// open against the v1 box, and a Team-wrapper seal/open, each under the
/// 50 ms owner limit per user-facing operation.
#[wasm_bindgen_test(async)]
async fn post_quantum_direct_and_team_steps_stay_under_the_user_facing_budget() {
    use openmates_sdk::crypto::{pq_seal, xwing};
    const LIMIT_MS: f64 = 50.0;
    let keygen = mean_ms("xwing_keygen", || async {
        let seed = xwing::generate_seed();
        let _ = xwing::public_key(&seed);
    })
    .await;
    let (_, alice) = enrolled(31).await;
    let (bob_record, bob) = enrolled(32).await;
    let pq_recipient = json!({"key_id":bob_record["key_id"],"public_key":bob_record["public_key"],
        "pq_key_id":bob_record["pq_key_id"],"pq_public_key":bob_record["pq_public_key"]});
    let v1_recipient = json!({"key_id":bob_record["key_id"],"public_key":bob_record["public_key"]});
    let seal_v1 = mean_ms("seal_direct_v1_recipient", || async {
        alice
            .seal_new_chat("team-1", &bob.own_hash(), &v1_recipient.to_string())
            .unwrap();
    })
    .await;
    let seal_v2 = mean_ms("seal_direct_omdm2_recipient", || async {
        alice
            .seal_new_chat("team-1", &bob.own_hash(), &pq_recipient.to_string())
            .unwrap();
    })
    .await;
    let sealed = alice
        .seal_new_chat("team-1", &bob.own_hash(), &pq_recipient.to_string())
        .unwrap();
    let body: Value = serde_json::from_str(&sealed.body_json()).unwrap();
    let slot = body["participant_key_envelopes"][bob.own_hash()].clone();
    let (v1, v2) = (
        slot["encrypted_chat_key"].as_str().unwrap().to_owned(),
        slot["encrypted_chat_key_v2"].as_str().unwrap().to_owned(),
    );
    let chat_id = sealed.chat_id();
    let open_v1 = mean_ms("open_direct_omdm1", || async {
        bob.open_envelope("team-1", &chat_id, &v1).unwrap();
    })
    .await;
    let open_v2 = mean_ms("open_direct_omdm2", || async {
        bob.open_envelope("team-1", &chat_id, &v2).unwrap();
    })
    .await;
    let seed = xwing::generate_seed();
    let public = xwing::public_key(&seed);
    let team_seal = mean_ms("seal_team_wrapper", || async {
        pq_seal::seal("OMTK2", &public, b"team-1|1|member", &[7u8; 160]).unwrap();
    })
    .await;
    let wrapper = pq_seal::seal("OMTK2", &public, b"team-1|1|member", &[7u8; 160]).unwrap();
    let team_open = mean_ms("open_team_wrapper", || async {
        pq_seal::open("OMTK2", &seed, b"team-1|1|member", &wrapper).unwrap();
    })
    .await;
    for (name, value) in [
        ("keygen", keygen),
        ("seal_direct_added", seal_v2 - seal_v1),
        ("open_direct_added", open_v2 - open_v1),
        ("seal_team", team_seal),
        ("open_team", team_open),
    ] {
        assert!(value < LIMIT_MS, "{name} took {value:.1} ms in wasm");
    }
}
