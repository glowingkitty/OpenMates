//! Web device-pairing approver export: the page-side handle of one
//! `openmates_sdk::pairing::ApproverSession`. The session (PIN, OPAQUE state,
//! session key, grant secret) lives in this WASM instance inside the shared
//! Worker; only wire values (messages, ciphertext, iv, pq_ct, version, grant
//! hash) and the PIN to display cross to JS. Replaces `createPairApprover` of
//! `@repo/pairing-crypto`. spec: specifications/features/auth#auth.pair-login.lifecycle
use openmates_sdk::pairing::{ApproverBundleInput, ApproverSession, PairContextFields};
use serde_json::json;
use wasm_bindgen::prelude::*;

const MAX_JSON_BYTES: usize = 16 * 1024;
const REFUSED: &str = "pair_approver";

fn refuse<E>(_: E) -> JsValue {
    // Fixed code: protocol errors never carry secret-dependent detail to the page.
    JsValue::from_str(REFUSED)
}

/// One single-use approver exchange; free it (or call `abort`) when done.
#[wasm_bindgen]
pub struct WebPairApprover {
    inner: ApproverSession,
}

#[wasm_bindgen]
impl WebPairApprover {
    /// `fields_json`: `{token, session_id, receiver_token_hash, authorizer_user_id,
    /// auto_logout_minutes}`; `receiver_pq_public_key`: the relay's X-Wing key
    /// (selects pairing v3) or undefined (v2).
    pub fn open(
        fields_json: &str,
        receiver_pq_public_key: Option<String>,
    ) -> Result<WebPairApprover, JsValue> {
        if fields_json.len() > MAX_JSON_BYTES {
            return Err(refuse(()));
        }
        let fields: PairContextFields = serde_json::from_str(fields_json).map_err(refuse)?;
        let inner =
            ApproverSession::new(&fields, receiver_pq_public_key.as_deref()).map_err(refuse)?;
        Ok(Self { inner })
    }

    /// The PIN to display.
    pub fn pin(&self) -> Result<String, JsValue> {
        self.inner.pin().map(str::to_owned).map_err(refuse)
    }

    /// Negotiated protocol version (2 or 3) to post with the OPAQUE response.
    pub fn protocol_version(&self) -> u8 {
        self.inner.protocol_version()
    }

    /// KE1 in, KE2 out.
    pub fn receive_request(&mut self, ke1: &str) -> Result<String, JsValue> {
        self.inner.receive_request(ke1).map_err(refuse)
    }

    /// Verifies KE3 (wrong PIN fails).
    pub fn verify_finish(&mut self, ke3: &str) -> Result<(), JsValue> {
        self.inner.verify_finish(ke3).map_err(refuse)
    }

    /// `bundle_json`: `{master_key_exported, user_email_salt, hashed_email, user_id,
    /// account_context?}`. Returns JSON `{protocol_version, encrypted_bundle, iv,
    /// pq_ct|null, grant_hash}`.
    pub fn seal(&mut self, bundle_json: &str) -> Result<String, JsValue> {
        if bundle_json.len() > MAX_JSON_BYTES {
            self.inner.abort();
            return Err(refuse(()));
        }
        let input: ApproverBundleInput = match serde_json::from_str(bundle_json) {
            Ok(input) => input,
            Err(_) => {
                self.inner.abort();
                return Err(refuse(()));
            }
        };
        let sealed = self.inner.seal(input).map_err(refuse)?;
        Ok(json!({
            "protocol_version": sealed.seal.protocol_version,
            "encrypted_bundle": sealed.seal.encrypted_bundle,
            "iv": sealed.seal.iv,
            "pq_ct": sealed.seal.pq_ct,
            "grant_hash": sealed.grant_hash,
        })
        .to_string())
    }

    /// Zeroizes all exchange secrets.
    pub fn abort(&mut self) {
        self.inner.abort();
    }
}
