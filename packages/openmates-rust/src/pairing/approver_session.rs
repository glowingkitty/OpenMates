//! Stateful approver (authorizer) exchange for the web shell: one pairing attempt
//! from PIN generation to the sealed bundle. Built on the stateless
//! `ApproverPairing` (version choice, context, bundle sealing) and the OPAQUE
//! server role in `opaque_roles`. All secrets (PIN, OPAQUE setup/record/state,
//! session key, grant secret) stay inside this struct, which the browser binding
//! keeps in the shared Worker; the page only sees wire values.
//! Mirrors the retired `createPairApprover` of `@repo/pairing-crypto`.
//! spec: specifications/features/auth#auth.pair-login.lifecycle
use super::{
    ApproverPairing, ApproverSeal, OpaqueIdentifiers, PairBundle, PairContextFields,
    create_server_registration_response, create_server_setup, finish_client_registration,
    finish_server_login, generate_receiver_capability, start_client_registration,
    start_server_login,
};
use crate::error::{Error, Result};
use rand::RngCore;
use serde::Deserialize;
use std::collections::BTreeMap;
use zeroize::Zeroizing;

const PIN_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRTUVWXY3468";
const PIN_LENGTH: usize = 6;

/// Account fields the page supplies for the bundle. The grant secret and the
/// protocol version are added by the session, so no secret grant crosses the page.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApproverBundleInput {
    /// Exported account master key (base64url), already held by the page.
    pub master_key_exported: String,
    /// Public email salt of the account.
    pub user_email_salt: String,
    /// Hashed account email.
    pub hashed_email: String,
    /// Authorizer user id; must equal the context's authorizer.
    pub user_id: String,
    /// Non-secret metadata for the receiver's local account.
    #[serde(default)]
    pub account_context: Option<BTreeMap<String, String>>,
}

/// Sealed bundle plus the hash of the freshly generated grant secret.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApproverSessionSeal {
    /// Ciphertext, nonce, optional `pq_ct` and the negotiated version.
    pub seal: ApproverSeal,
    /// SHA-256 hex of the grant secret, posted as `grant_hash`.
    pub grant_hash: String,
}

#[derive(PartialEq)]
enum Stage {
    Ready,
    AwaitFinish,
    Verified,
    Closed,
}

/// One single-use approver exchange. Every step consumes its predecessor's state,
/// also on error (the exchange is then closed and zeroized).
pub struct ApproverSession {
    pairing: ApproverPairing,
    ids: OpaqueIdentifiers,
    pin: Option<Zeroizing<String>>,
    setup: Option<Zeroizing<String>>,
    record: Option<String>,
    server_state: Option<Zeroizing<String>>,
    session_key: Option<Zeroizing<String>>,
    stage: Stage,
}

fn generate_pin() -> Zeroizing<String> {
    // Rejection sampling keeps every alphabet character equally likely.
    let limit = (256 / PIN_ALPHABET.len()) * PIN_ALPHABET.len();
    let mut pin = Zeroizing::new(String::with_capacity(PIN_LENGTH));
    let mut rng = rand::rngs::OsRng;
    while pin.len() < PIN_LENGTH {
        let mut one = [0u8; 1];
        rng.fill_bytes(&mut one);
        let byte = one[0];
        if usize::from(byte) < limit {
            pin.push(char::from(
                PIN_ALPHABET[usize::from(byte) % PIN_ALPHABET.len()],
            ));
        }
    }
    pin
}

impl ApproverSession {
    /// Start an exchange: choose v2/v3 from `receiver_pq_public_key`, generate the
    /// PIN and run the local OPAQUE registration for it.
    ///
    /// # Errors
    /// Same as `ApproverPairing::new`; `Error::Crypto` if OPAQUE registration fails.
    pub fn new(fields: &PairContextFields, receiver_pq_public_key: Option<&str>) -> Result<Self> {
        let pairing = ApproverPairing::new(fields, receiver_pq_public_key)?;
        let ids = pairing.identifiers()?;
        let pin = generate_pin();
        let setup = create_server_setup();
        let start = start_client_registration(&pin)?;
        let response = create_server_registration_response(
            &setup,
            pairing.context(),
            &start.registration_request,
        )?;
        let record =
            finish_client_registration(&pin, &start.client_registration_state, &response, &ids)?;
        Ok(Self {
            pairing,
            ids,
            pin: Some(pin),
            setup: Some(setup),
            record: Some(record),
            server_state: None,
            session_key: None,
            stage: Stage::Ready,
        })
    }

    /// The PIN to show the user.
    ///
    /// # Errors
    /// `Error::Crypto` once the exchange is closed.
    pub fn pin(&self) -> Result<&str> {
        self.pin.as_deref().map(String::as_str).ok_or(Error::Crypto)
    }

    /// Negotiated protocol version (2 or 3), posted with the OPAQUE response.
    pub fn protocol_version(&self) -> u8 {
        self.pairing.protocol_version()
    }

    /// Answer the receiver's KE1 with KE2. Single use.
    ///
    /// # Errors
    /// `Error::Crypto` when out of order or OPAQUE rejects the request; closes the exchange.
    pub fn receive_request(&mut self, ke1: &str) -> Result<String> {
        let result = self.start_login(ke1);
        if result.is_err() {
            self.abort();
        }
        result
    }

    fn start_login(&mut self, ke1: &str) -> Result<String> {
        if self.stage != Stage::Ready {
            return Err(Error::Crypto);
        }
        self.stage = Stage::AwaitFinish;
        let setup = self.setup.take().ok_or(Error::Crypto)?;
        let record = self.record.take().ok_or(Error::Crypto)?;
        let started = start_server_login(&setup, &record, ke1, self.pairing.context(), &self.ids)?;
        self.server_state = Some(started.server_login_state);
        Ok(started.login_response)
    }

    /// Verify KE3; a wrong PIN or identity fails here.
    ///
    /// # Errors
    /// `Error::Crypto` when out of order or the receiver cannot be authenticated; closes the exchange.
    pub fn verify_finish(&mut self, ke3: &str) -> Result<()> {
        let result = self.finish_login(ke3);
        if result.is_err() {
            self.abort();
        }
        result
    }

    fn finish_login(&mut self, ke3: &str) -> Result<()> {
        if self.stage != Stage::AwaitFinish {
            return Err(Error::Crypto);
        }
        let state = self.server_state.take().ok_or(Error::Crypto)?;
        self.session_key = Some(finish_server_login(&state, ke3, &self.ids)?);
        self.stage = Stage::Verified;
        Ok(())
    }

    /// Seal the account bundle with a fresh grant secret. Single use; the exchange
    /// is closed afterwards, also on error.
    ///
    /// # Errors
    /// `Error::Crypto` when the proof was not verified or sealing fails.
    pub fn seal(&mut self, input: ApproverBundleInput) -> Result<ApproverSessionSeal> {
        let result = self.seal_inner(input);
        self.abort();
        result
    }

    fn seal_inner(&mut self, input: ApproverBundleInput) -> Result<ApproverSessionSeal> {
        if self.stage != Stage::Verified {
            return Err(Error::Crypto);
        }
        let key = self.session_key.take().ok_or(Error::Crypto)?;
        let (grant_secret, grant_hash) = generate_receiver_capability();
        let bundle = PairBundle {
            protocol_version: self.pairing.protocol_version(),
            master_key_exported: input.master_key_exported,
            grant_secret,
            user_email_salt: input.user_email_salt,
            hashed_email: input.hashed_email,
            user_id: input.user_id,
            account_context: input.account_context,
        };
        let seal = self.pairing.seal_bundle(&key, bundle)?;
        Ok(ApproverSessionSeal { seal, grant_hash })
    }

    /// Drop and zeroize every secret; later calls fail.
    pub fn abort(&mut self) {
        self.pin = None;
        self.setup = None;
        self.record = None;
        self.server_state = None;
        self.session_key = None;
        self.stage = Stage::Closed;
    }
}
