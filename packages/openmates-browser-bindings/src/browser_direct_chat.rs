//! Worker-side Direct-chat keys over the core (`openmates_sdk::client::DirectChatKeys`):
//! the web twin of `directChatService.ts` / `directChatCrypto.ts`. HTTP, the
//! account-key cache and chat-key injection stay in the Worker/page; this unit
//! takes and returns the server's JSON bodies and the opened chat key bytes
//! (Worker only). No Debug; secrets are zeroized on drop.
use crate::browser_crypto::BrowserMasterCrypto;
use openmates_sdk::client::{DirectChatKeys, NewDirectChat, UpgradePlan};
use openmates_sdk::crypto::master::MasterCapability;
use serde_json::{Value, json};
use std::rc::Rc;
use wasm_bindgen::prelude::*;
use web_sys::CryptoKey;

const MAX_JSON_BYTES: usize = 64 * 1024;
const REFUSED: &str = "direct_chat";

fn refuse<E>(_: E) -> JsValue {
    JsValue::from_str(REFUSED)
}

fn parse(json: &str) -> Result<Value, JsValue> {
    if json.len() > MAX_JSON_BYTES {
        return Err(refuse(()));
    }
    serde_json::from_str(json).map_err(refuse)
}

fn capability(key: CryptoKey) -> Result<MasterCapability, JsValue> {
    let port = BrowserMasterCrypto::new(key).map_err(refuse)?;
    Ok(MasterCapability::from_browser_port(Rc::new(port)))
}

fn chat_key_bytes(bytes: &[u8]) -> Result<[u8; 32], JsValue> {
    bytes.try_into().map_err(refuse)
}

/// The unlocked Direct-chat identity of the signed-in account.
#[wasm_bindgen]
pub struct WebDirectChat {
    keys: DirectChatKeys,
}

/// A sealed new Direct chat; `take_chat_key` hands the key to the Worker once.
#[wasm_bindgen]
pub struct WebNewDirectChat {
    inner: NewDirectChat,
}

#[wasm_bindgen]
impl WebNewDirectChat {
    #[wasm_bindgen(getter)]
    pub fn chat_id(&self) -> String {
        self.inner.chat_id.clone()
    }
    /// JSON body for `POST /v1/teams/{team}/direct-chats`.
    #[wasm_bindgen(getter)]
    pub fn body_json(&self) -> String {
        self.inner.body.to_string()
    }
    /// The raw 32-byte chat key (for `ChatKeyManager.injectKey` in the Worker).
    pub fn chat_key(&self) -> Vec<u8> {
        self.inner.chat_key.to_vec()
    }
}

#[wasm_bindgen]
impl WebDirectChat {
    /// PUT bodies completing enrolment from the GET `key` record (JSON or
    /// undefined): `{"identity": body|null, "pq": body|null}`. PUT `identity` to
    /// `/v1/account/chat-encryption-key` (409: GET again and call again), then
    /// `pq` to `/v1/account/chat-encryption-key/pq` (409/404 keep v1). Both are
    /// null for an enrolled account, so the call is idempotent.
    pub async fn enrolment_bodies(
        master_key: CryptoKey,
        record_json: Option<String>,
    ) -> Result<String, JsValue> {
        let record = record_json.as_deref().map(parse).transpose()?;
        let master = capability(master_key)?;
        let bodies = DirectChatKeys::enrolment_bodies(record.as_ref(), &master)
            .await
            .map_err(refuse)?;
        Ok(bodies.to_string())
    }

    /// Unlock the identity from the server's `key` record.
    pub async fn open(
        master_key: CryptoKey,
        account_id: String,
        record_json: String,
    ) -> Result<WebDirectChat, JsValue> {
        let record = parse(&record_json)?;
        let master = capability(master_key)?;
        let keys = DirectChatKeys::recover(&record, &master, &account_id)
            .await
            .map_err(refuse)?;
        Ok(Self { keys })
    }

    pub fn key_id(&self) -> String {
        self.keys.key_id().to_owned()
    }
    pub fn public_key(&self) -> String {
        self.keys.public_key().to_owned()
    }
    pub fn pq_key_id(&self) -> Option<String> {
        self.keys.pq_key_id().map(str::to_owned)
    }
    /// SHA-256 of the account ID (participant hash).
    pub fn own_hash(&self) -> String {
        self.keys.own_hash()
    }

    /// Chat key of a Direct chat row (JSON with `id`, `chat_visibility`,
    /// `participant_user_hashes`, `encrypted_chat_key`, `encrypted_chat_key_v2`).
    /// OMDM2 when this account has the X-Wing key, else OMDM1.
    pub fn open_chat_key(&self, team_id: &str, row_json: &str) -> Result<Vec<u8>, JsValue> {
        let key = self
            .keys
            .open_chat_key(team_id, &parse(row_json)?)
            .map_err(refuse)?;
        Ok(key.to_vec())
    }

    /// Chat key from one stored envelope (`OMDM1.`/`OMDM2.`) when no row is at hand.
    pub fn open_envelope(
        &self,
        team_id: &str,
        chat_id: &str,
        envelope: &str,
    ) -> Result<Vec<u8>, JsValue> {
        if envelope.len() > MAX_JSON_BYTES {
            return Err(refuse(()));
        }
        let key = self
            .keys
            .open_envelope(team_id, chat_id, envelope)
            .map_err(refuse)?;
        Ok(key.to_vec())
    }

    /// Seal a new Direct chat for this account and the recipient (JSON from
    /// `GET /v1/teams/{team}/members/{hash}/chat-encryption-key`). Writes OMDM1
    /// and, for every participant with an X-Wing key, OMDM2.
    pub fn seal_new_chat(
        &self,
        team_id: &str,
        recipient_hash: &str,
        recipient_json: &str,
    ) -> Result<WebNewDirectChat, JsValue> {
        let inner = self
            .keys
            .seal_new_chat(team_id, recipient_hash, &parse(recipient_json)?)
            .map_err(refuse)?;
        Ok(WebNewDirectChat { inner })
    }

    /// Checks the server's `chat` projection opens to the generated key.
    pub fn verify_created(
        &self,
        team_id: &str,
        chat_id: &str,
        chat_json: &str,
        chat_key: Vec<u8>,
    ) -> Result<(), JsValue> {
        let key = zeroize::Zeroizing::new(chat_key);
        let key = zeroize::Zeroizing::new(chat_key_bytes(&key)?);
        self.keys
            .verify_created(team_id, chat_id, &parse(chat_json)?, &key)
            .map_err(refuse)
    }

    /// Next upgrade step for a cached Direct row: JSON `{"step":"done"}`,
    /// `{"step":"seal","chat_id","own_hash","body"}` (PUT to
    /// `/v1/direct-chats/{chat}/key-envelopes/{own_hash}/v2`) or
    /// `{"step":"confirm","chat_id"}`.
    pub fn plan_upgrade(&self, team_id: &str, row_json: &str) -> Result<String, JsValue> {
        let plan = self
            .keys
            .plan_upgrade(team_id, &parse(row_json)?)
            .map_err(refuse)?;
        Ok(match plan {
            UpgradePlan::Done => json!({"step":"done"}),
            UpgradePlan::Seal {
                chat_id,
                own_hash,
                body,
            } => {
                json!({"step":"seal","chat_id":chat_id,"own_hash":own_hash,"body":body})
            }
            UpgradePlan::Confirm { chat_id } => json!({"step":"confirm","chat_id":chat_id}),
        }
        .to_string())
    }

    /// Before POST confirm-v2: the v2 copy of `v2_row_json` must equal the v1 key.
    pub fn verify_upgrade(
        &self,
        team_id: &str,
        v1_row_json: &str,
        v2_row_json: &str,
    ) -> Result<(), JsValue> {
        self.keys
            .verify_upgrade(team_id, &parse(v1_row_json)?, &parse(v2_row_json)?)
            .map_err(refuse)
    }
}

#[cfg(test)]
#[path = "browser_direct_chat_tests.rs"]
mod tests;
