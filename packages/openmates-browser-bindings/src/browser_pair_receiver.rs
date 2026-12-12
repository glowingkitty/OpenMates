//! Web pairing receiver (the device that logs in by pairing). Runs the OPAQUE
//! client role and the X-Wing offer of pairing v3 in the shared auth Worker; the
//! page holds an integer handle and sees only wire values, the receiver
//! capability it must present to the relay, and the decrypted account bundle it
//! needs to store the paired session. Mirrors `Client::begin_pair` of the core.
//! spec: specifications/features/auth#auth.pair-login.lifecycle
use openmates_sdk::pairing::{
    PairContextFields, PairPqOffer, PairReceiver, create_pair_context, generate_receiver_capability,
};
use serde_json::json;
use wasm_bindgen::prelude::*;
use zeroize::Zeroize;

const MAX_JSON_BYTES: usize = 16 * 1024;
const REFUSED: &str = "pair_receiver";

fn refuse<E>(_: E) -> JsValue {
    JsValue::from_str(REFUSED)
}

/// One single-use receiver exchange; free it (or call `abort`) when done.
#[wasm_bindgen]
pub struct WebPairReceiver {
    secret: String,
    hash: String,
    offer: Option<PairPqOffer>,
    receiver: Option<PairReceiver>,
    negotiated: Option<u8>,
}

fn version(negotiated: Option<u32>) -> Result<u8, JsValue> {
    match negotiated {
        None | Some(2) => Ok(2),
        Some(3) => Ok(3),
        Some(_) => Err(refuse(())),
    }
}

#[wasm_bindgen]
impl WebPairReceiver {
    /// Generates the receiver capability and (when `offer_pq`) an ephemeral
    /// X-Wing offer for pairing v3.
    pub fn open(offer_pq: bool) -> WebPairReceiver {
        let (secret, hash) = generate_receiver_capability();
        Self {
            secret,
            hash,
            offer: offer_pq.then(PairPqOffer::generate),
            receiver: None,
            negotiated: None,
        }
    }

    /// Receiver capability secret (sent as the bearer of receiver requests).
    pub fn secret(&self) -> String {
        self.secret.clone()
    }

    /// Hash of the capability secret, posted at initiate.
    pub fn hash(&self) -> String {
        self.hash.clone()
    }

    /// The X-Wing public key to post at initiate, or undefined without an offer.
    pub fn pq_public_key(&self) -> Option<String> {
        self.offer.as_ref().map(PairPqOffer::public_key)
    }

    /// The relay refused the offer (server predates v3): continue as v2 only.
    pub fn decline_offer(&mut self) {
        self.offer = None;
    }

    /// `fields_json`: `{token, session_id, receiver_token_hash, authorizer_user_id,
    /// auto_logout_minutes}`. Returns KE1 for the relay.
    pub fn start(&mut self, fields_json: &str, pin: &str) -> Result<String, JsValue> {
        if fields_json.len() > MAX_JSON_BYTES || self.receiver.is_some() {
            self.abort();
            return Err(refuse(()));
        }
        let built = (|| {
            let fields: PairContextFields = serde_json::from_str(fields_json).map_err(refuse)?;
            if fields.receiver_token_hash != self.hash {
                return Err(refuse(()));
            }
            let context = create_pair_context(&fields).map_err(refuse)?;
            match self.offer.take() {
                Some(offer) => PairReceiver::new_with_offer(&context, pin, offer),
                None => PairReceiver::new(&context, pin),
            }
            .map_err(refuse)
        })();
        match built {
            Ok(receiver) => {
                let request = receiver.request().to_owned();
                self.receiver = Some(receiver);
                Ok(request)
            }
            Err(error) => {
                self.abort();
                Err(error)
            }
        }
    }

    /// KE2 in, KE3 out. `negotiated` is the relay's `negotiated_protocol_version`
    /// (absent means v2). A wrong PIN or a forged version fails and aborts.
    pub fn respond(&mut self, ke2: &str, negotiated: Option<u32>) -> Result<String, JsValue> {
        let step = (|| {
            let version = version(negotiated)?;
            let receiver = self.receiver.as_mut().ok_or_else(|| refuse(()))?;
            let ke3 = receiver
                .receive_response_for_version(ke2, version)
                .map_err(refuse)?;
            Ok((version, ke3))
        })();
        match step {
            Ok((version, ke3)) => {
                self.negotiated = Some(version);
                Ok(ke3)
            }
            Err(error) => {
                self.abort();
                Err(error)
            }
        }
    }

    /// Decrypts the bundle under the version fixed at `respond`; a v2 bundle under
    /// v3 (or `pq_ct` under v2) fails closed. Returns the bundle JSON
    /// `{protocol_version, master_key_exported, grant_secret, user_email_salt,
    /// hashed_email, user_id, account_context?}` and ends the exchange.
    pub fn decrypt(
        &mut self,
        encrypted_bundle: &str,
        iv: &str,
        pq_ct: Option<String>,
        negotiated: Option<u32>,
    ) -> Result<String, JsValue> {
        let opened = (|| {
            let version = version(negotiated)?;
            if self.negotiated != Some(version) {
                return Err(refuse(()));
            }
            let receiver = self.receiver.as_mut().ok_or_else(|| refuse(()))?;
            match (version, pq_ct) {
                (3, Some(ct)) => receiver.decrypt_bundle_v3(encrypted_bundle, iv, &ct),
                (2, None) => receiver.decrypt_bundle(encrypted_bundle, iv),
                _ => return Err(refuse(())),
            }
            .map_err(refuse)
        })();
        self.abort();
        let bundle = opened?;
        Ok(json!(bundle).to_string())
    }

    /// Zeroizes all exchange secrets.
    pub fn abort(&mut self) {
        if let Some(receiver) = self.receiver.as_mut() {
            receiver.abort();
        }
        self.receiver = None;
        self.offer = None;
        self.negotiated = None;
    }
}

impl Drop for WebPairReceiver {
    fn drop(&mut self) {
        self.abort();
        self.secret.zeroize();
        self.hash.zeroize();
    }
}

#[cfg(test)]
#[path = "browser_pair_receiver_tests.rs"]
mod tests;
