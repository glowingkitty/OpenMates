//! Receiver side of device pairing for Apple shells that relay over their own
//! HTTP (the Watch). Mirrors `Client::begin_pair`/`submit_pair_pin`/`finish_pair`
//! in `openmates_sdk`: the session offers an X-Wing key for pairing v3, may drop
//! it for a server that predates v3, and every secret stays inside the core.

use crate::CoreError;
use openmates_sdk::pairing::{self, PairPqOffer, PairReceiver};
use std::sync::Mutex;

use crate::pairing::PairContextFieldsRecord;

/// The decrypted account bundle of a finished pairing (secret fields).
#[derive(uniffi::Record)]
pub struct PairReceiverBundleRecord {
    /// Protocol version the bundle was sealed for (2 or 3).
    pub protocol_version: u8,
    /// Base64 master key.
    pub master_key_exported: String,
    /// Grant secret (base64url) to post to the relay's complete step.
    pub grant_secret: String,
    /// The account's `user_email_salt`.
    pub user_email_salt: String,
    /// The account's `hashed_email`.
    pub hashed_email: String,
    /// Approving account's user id.
    pub user_id: String,
    /// `encrypted_email_with_master_key` envelope of the account context.
    pub encrypted_email_with_master_key: Option<String>,
}

struct State {
    offer: Option<PairPqOffer>,
    receiver: Option<PairReceiver>,
}

/// One receiver pairing attempt held by the core.
#[derive(uniffi::Object)]
pub struct PairReceiverSession {
    state: Mutex<State>,
}

fn locked(state: &Mutex<State>) -> std::sync::MutexGuard<'_, State> {
    state
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[uniffi::export]
impl PairReceiverSession {
    /// Start an attempt with a fresh X-Wing offer.
    #[uniffi::constructor]
    pub fn new() -> Self {
        Self {
            state: Mutex::new(State {
                offer: Some(PairPqOffer::generate()),
                receiver: None,
            }),
        }
    }

    /// The X-Wing public key to send as `receiver_pq_public_key`; `None` after
    /// `drop_offer`.
    pub fn offer_public_key(&self) -> Option<String> {
        locked(&self.state)
            .offer
            .as_ref()
            .map(PairPqOffer::public_key)
    }

    /// Forget the offer (the server refused the unknown field: pairing runs as
    /// v2 exactly as before).
    pub fn drop_offer(&self) {
        locked(&self.state).offer = None;
    }

    /// Build the receiver for the approved context and PIN and return KE1.
    ///
    /// # Errors
    /// `Invalid` for an invalid context, `Crypto` for an invalid PIN.
    pub fn start(&self, fields: PairContextFieldsRecord, pin: String) -> Result<String, CoreError> {
        let pin = zeroize::Zeroizing::new(pin);
        let fields = pairing::PairContextFields {
            token: fields.token,
            session_id: fields.session_id,
            receiver_token_hash: fields.receiver_token_hash,
            authorizer_user_id: fields.authorizer_user_id,
            auto_logout_minutes: fields.auto_logout_minutes,
        };
        let context = pairing::create_pair_context(&fields)?;
        let mut state = locked(&self.state);
        // Move the seed into the receiver so only one copy exists (zeroized there).
        let receiver = match state.offer.take() {
            Some(offer) => PairReceiver::new_with_offer(&context, &pin, offer)?,
            None => PairReceiver::new(&context, &pin)?,
        };
        let ke1 = receiver.request().to_owned();
        state.receiver = Some(receiver);
        Ok(ke1)
    }

    /// Verify KE2 under the version the approver chose (2 when the relay sent
    /// none) and return KE3. A failure closes the attempt.
    ///
    /// # Errors
    /// `Crypto` for a wrong PIN, message or version.
    pub fn receive_response(&self, ke2: String, version: u8) -> Result<String, CoreError> {
        let mut state = locked(&self.state);
        let receiver = state
            .receiver
            .as_mut()
            .ok_or(openmates_sdk::Error::Crypto)?;
        Ok(receiver.receive_response_for_version(&ke2, version)?)
    }

    /// Open the approver's bundle for the negotiated version. v3 needs `pq_ct`;
    /// v2 must not carry one. Single use: closes the attempt.
    ///
    /// # Errors
    /// `Crypto` for tampering, a version mismatch or a missing/unexpected `pq_ct`.
    pub fn decrypt_bundle(
        &self,
        encrypted_bundle: String,
        iv: String,
        pq_ct: Option<String>,
        version: u8,
    ) -> Result<PairReceiverBundleRecord, CoreError> {
        let mut state = locked(&self.state);
        let receiver = state
            .receiver
            .as_mut()
            .ok_or(openmates_sdk::Error::Crypto)?;
        let bundle = match (version, pq_ct) {
            (3, Some(ct)) => receiver.decrypt_bundle_v3(&encrypted_bundle, &iv, &ct)?,
            (2, None) => receiver.decrypt_bundle(&encrypted_bundle, &iv)?,
            _ => {
                receiver.abort();
                return Err(openmates_sdk::Error::Crypto.into());
            }
        };
        state.offer = None;
        let encrypted_email = bundle
            .account_context
            .as_ref()
            .and_then(|c| c.get("encrypted_email_with_master_key"))
            .cloned();
        Ok(PairReceiverBundleRecord {
            protocol_version: bundle.protocol_version,
            master_key_exported: bundle.master_key_exported,
            grant_secret: bundle.grant_secret,
            user_email_salt: bundle.user_email_salt,
            hashed_email: bundle.hashed_email,
            user_id: bundle.user_id,
            encrypted_email_with_master_key: encrypted_email,
        })
    }

    /// Drop and zeroize every secret.
    pub fn abort(&self) {
        let mut state = locked(&self.state);
        state.offer = None;
        if let Some(receiver) = state.receiver.as_mut() {
            receiver.abort();
        }
        state.receiver = None;
    }
}

impl Default for PairReceiverSession {
    fn default() -> Self {
        Self::new()
    }
}
