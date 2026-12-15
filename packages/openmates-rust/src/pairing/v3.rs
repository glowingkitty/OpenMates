//! Pairing v3: post-quantum hybrid bundle transfer on top of the v2 OPAQUE flow.
//! The receiver offers an ephemeral X-Wing key; the approver binds its key id into
//! the context and the OPAQUE identities and mixes the X-Wing secret into the
//! bundle key. Mirrors `docs/plans/post-quantum-hybrid/plan.yml` (`pairing_v3`);
//! shared by the CLI/TUI receiver and the approver bindings (Apple, web).
//!
//! Wire format (v2 stays byte-identical):
//! - context v3 = `["openmates-pair",3,token,session_id,receiver_token_hash,
//!   authorizer_user_id,auto_logout_minutes,receiver_pq_key_id]`;
//! - OPAQUE identities `openmates-pair-v3/client/<ctx3>` and `.../server/<ctx3>`;
//! - bundle key = HKDF-SHA256(ikm = session_key || ss_xwing, salt =
//!   SHA-256(ctx3 || ct), info = `openmates-pair-v3/bundle`), AES-256-GCM,
//!   AAD = ctx3, `bundle.protocol_version` = 3.
use super::{OpaqueIdentifiers, PairBundle, PairContextFields, create_pair_context};
use crate::{
    crypto::{self, Key, pq_seal, xwing},
    error::{Error, Result},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

const MAX_CONTEXT_V3_BYTES: usize = 640;

/// Receiver-side ephemeral X-Wing key for one pairing attempt. The seed is
/// zeroized on drop; no `Debug`. Dropped by the receiver on abort, after the
/// bundle is decrypted, or when the approver negotiated v2.
#[derive(Clone)]
pub struct PairPqOffer {
    seed: Zeroizing<[u8; xwing::SEED_LEN]>,
}

impl PairPqOffer {
    /// Create a fresh random offer.
    pub fn generate() -> Self {
        Self {
            seed: xwing::generate_seed(),
        }
    }

    /// The 1216-byte X-Wing public key as base64url, uploaded to the relay as
    /// `receiver_pq_public_key`.
    pub fn public_key(&self) -> String {
        URL_SAFE_NO_PAD.encode(xwing::public_key(&self.seed))
    }

    /// Lowercase hex SHA-256 of the public key; bound into context v3.
    pub fn key_id(&self) -> String {
        pq_seal::key_id(&xwing::public_key(&self.seed))
    }

    pub(super) fn into_seed(self) -> Zeroizing<[u8; xwing::SEED_LEN]> {
        self.seed
    }
}

/// Receiver state kept for a v3 negotiation (seed, context, OPAQUE session key).
pub(super) struct ReceiverPq {
    pub(super) seed: Zeroizing<[u8; xwing::SEED_LEN]>,
    pub(super) context: String,
    /// Set once KE2 was verified under the v3 identities.
    pub(super) session_key: Option<Zeroizing<Vec<u8>>>,
}

/// Encrypted bundle, nonce and X-Wing ciphertext the approver posts to
/// `/authorize/{token}`. Contains no secret in the clear.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PairBundleSeal {
    /// AES-256-GCM ciphertext (base64url).
    pub encrypted_bundle: String,
    /// 12-byte nonce (base64url).
    pub iv: String,
    /// 1120-byte X-Wing ciphertext (base64url), sent as `pq_ct`.
    pub pq_ct: String,
}

fn decode_exact(value: &str, len: usize) -> Result<Zeroizing<Vec<u8>>> {
    let raw = crypto::decode_url(value, len)?;
    if raw.len() != len || URL_SAFE_NO_PAD.encode(raw.as_slice()) != value {
        return Err(Error::Crypto);
    }
    Ok(raw)
}

/// Key id (lowercase hex SHA-256) of a base64url X-Wing public key received from
/// the relay; the approver recomputes it instead of trusting `receiver_pq_key_id`.
///
/// # Errors
/// `Error::Crypto` unless the key is canonical base64url of exactly 1216 bytes.
pub fn pair_pq_key_id(public_key: &str) -> Result<String> {
    Ok(pq_seal::key_id(&decode_exact(
        public_key,
        xwing::PUBLIC_KEY_LEN,
    )?))
}

fn valid_key_id(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

/// Build context v3: the v2 fields with version 3 and the receiver's key id.
///
/// # Errors
/// `Error::Invalid` for invalid fields or a key id that is not 64 lowercase hex.
pub fn create_pair_context_v3(
    fields: &PairContextFields,
    receiver_pq_key_id: &str,
) -> Result<String> {
    if !valid_key_id(receiver_pq_key_id) {
        return Err(Error::Invalid("Invalid pairing context."));
    }
    // Reuse the v2 builder for field validation, then re-encode with version 3.
    let v2: Value =
        serde_json::from_str(&create_pair_context(fields)?).map_err(|_| Error::Crypto)?;
    let mut parts = v2.as_array().cloned().ok_or(Error::Crypto)?;
    parts[1] = json!(3);
    parts.push(json!(receiver_pq_key_id));
    Ok(Value::Array(parts).to_string())
}

/// Strictly parse a v3 context; the canonical re-encoding must match exactly.
pub(super) fn validate_context_v3(context: &str) -> Result<(PairContextFields, String)> {
    if context.len() > MAX_CONTEXT_V3_BYTES {
        return Err(Error::Crypto);
    }
    let parsed: Value = serde_json::from_str(context).map_err(|_| Error::Crypto)?;
    let parts = parsed
        .as_array()
        .filter(|v| v.len() == 8)
        .ok_or(Error::Crypto)?;
    if parts[0] != "openmates-pair" || parts[1] != 3 {
        return Err(Error::Crypto);
    }
    let fields: PairContextFields = serde_json::from_value(json!({
        "token": parts[2], "session_id": parts[3], "receiver_token_hash": parts[4],
        "authorizer_user_id": parts[5], "auto_logout_minutes": parts[6],
    }))
    .map_err(|_| Error::Crypto)?;
    let key_id = parts[7].as_str().ok_or(Error::Crypto)?.to_owned();
    if create_pair_context_v3(&fields, &key_id)? != context {
        return Err(Error::Crypto);
    }
    Ok((fields, key_id))
}

impl OpaqueIdentifiers {
    /// OPAQUE identities of pairing v3 for `context_v3`; they bind the receiver's
    /// X-Wing key id, so a substituted key breaks the login on both sides.
    ///
    /// # Errors
    /// `Error::Crypto` when `context_v3` is not a canonical v3 context.
    pub fn pairing_v3(context_v3: &str) -> Result<Self> {
        validate_context_v3(context_v3)?;
        Ok(Self {
            client: format!("openmates-pair-v3/client/{context_v3}"),
            server: format!("openmates-pair-v3/server/{context_v3}"),
        })
    }
}

/// Bundle key v3. Both secrets must contribute: the OPAQUE key authenticates the
/// PIN, the X-Wing secret protects a recorded transcript against a quantum
/// attacker. The salt binds the context and the KEM ciphertext.
pub(super) fn bundle_key_v3(
    context: &str,
    session_key: &[u8],
    ss: &[u8; 32],
    ct: &[u8],
) -> Result<Key> {
    let mut ikm = Zeroizing::new(Vec::with_capacity(session_key.len() + ss.len()));
    ikm.extend_from_slice(session_key);
    ikm.extend_from_slice(ss);
    let mut salt = Sha256::new();
    salt.update(context.as_bytes());
    salt.update(ct);
    crypto::hkdf_sha256(&ikm, &salt.finalize(), b"openmates-pair-v3/bundle")
}

/// Approver role, v3 authorize step: encapsulate to the receiver's X-Wing key and
/// seal `bundle` for `/authorize/{token}`.
///
/// `session_key` is the base64url OPAQUE session key from `finish_server_login`
/// (or `finish_client_login`). The key is zeroized by its `Zeroizing` owner.
///
/// # Errors
/// `Error::Crypto` for a non-canonical context or key, a key id that does not
/// match `receiver_pq_public_key`, a bundle that is not `protocol_version` 3 or
/// does not match the context's authorizer, or any KEM/AEAD failure.
pub fn seal_pair_bundle_v3(
    context_v3: &str,
    session_key: &str,
    receiver_pq_public_key: &str,
    bundle: &PairBundle,
) -> Result<PairBundleSeal> {
    let (fields, key_id) = validate_context_v3(context_v3)?;
    let public = decode_exact(receiver_pq_public_key, xwing::PUBLIC_KEY_LEN)?;
    if pq_seal::key_id(&public) != key_id {
        return Err(Error::Crypto);
    }
    bundle.validate(&fields.authorizer_user_id, 3)?;
    let session = crypto::decode_url(session_key, 64)?;
    let (ss, ct) = xwing::encapsulate(&public)?;
    let key = bundle_key_v3(context_v3, &session, &ss, &ct)?;
    let mut iv = [0u8; 12];
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut iv);
    let plaintext = Zeroizing::new(serde_json::to_vec(bundle).map_err(|_| Error::Crypto)?);
    let sealed = crypto::encrypt_aead(&plaintext, &key, &iv, context_v3.as_bytes())?;
    Ok(PairBundleSeal {
        encrypted_bundle: URL_SAFE_NO_PAD.encode(sealed),
        iv: URL_SAFE_NO_PAD.encode(iv),
        pq_ct: URL_SAFE_NO_PAD.encode(ct),
    })
}

impl super::PairReceiver {
    /// Like `new`, but also holds the receiver's X-Wing `offer` so the approver
    /// may negotiate v3. `context` is the v2 context; the v3 context is derived
    /// from it and the offer's key id.
    ///
    /// # Errors
    /// Same as `new`.
    pub fn new_with_offer(context: &str, pin: &str, offer: PairPqOffer) -> Result<Self> {
        let mut receiver = Self::new(context, pin)?;
        let context_v3 = create_pair_context_v3(&receiver.fields, &offer.key_id())?;
        receiver.pq = Some(ReceiverPq {
            seed: offer.into_seed(),
            context: context_v3,
            session_key: None,
        });
        Ok(receiver)
    }

    /// Open a v3 bundle: decapsulate `pq_ct` with the offer seed, derive the
    /// bundle key and require `protocol_version` 3. Single use: consumes all
    /// receiver state, also on error. Refuses when v3 was not negotiated.
    ///
    /// # Errors
    /// `Error::Crypto` for any tampering, wrong length ciphertext, wrong
    /// context, downgraded bundle or missing negotiation.
    pub fn decrypt_bundle_v3(
        &mut self,
        encrypted_bundle: &str,
        iv: &str,
        pq_ct: &str,
    ) -> Result<PairBundle> {
        let result = self.open_bundle_v3(encrypted_bundle, iv, pq_ct);
        self.abort();
        result
    }

    fn open_bundle_v3(
        &mut self,
        encrypted_bundle: &str,
        iv: &str,
        pq_ct: &str,
    ) -> Result<PairBundle> {
        let pq = self.pq.take().ok_or(Error::Crypto)?;
        let session = pq.session_key.as_ref().ok_or(Error::Crypto)?;
        let ct = decode_exact(pq_ct, xwing::CIPHERTEXT_LEN)?;
        let ss = xwing::decapsulate(&pq.seed, &ct)?;
        let key = bundle_key_v3(&pq.context, session, &ss, &ct)?;
        let nonce = crypto::decode_url(iv, 12)?;
        let ciphertext = crypto::decode_url(encrypted_bundle, 65536)?;
        let plaintext = crypto::decrypt_aead(&ciphertext, &key, &nonce, pq.context.as_bytes())?;
        self.parse_bundle(&plaintext, 3)
    }
}
