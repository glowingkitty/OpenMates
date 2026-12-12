//! Hybrid (X-Wing) chat-recovery envelopes: completion payload v3, typed
//! output v4 and metadata v3, beside the classical v1/v2 (plan
//! post-quantum-hybrid D6).
//!
//! The X-Wing seed comes from the chat key (HKDF-SHA256, salt
//! SHA-256("openmates:chat-recovery-pq:v3"), info = length-prefixed chat id ||
//! key version), never from the X25519 recovery key: a quantum attacker who
//! recovers that key from its public half must not learn the seed. A hybrid
//! envelope is `{"v","ct","nonce","ciphertext"}`; the AES-256-GCM key is
//! HKDF-SHA256(ikm = X-Wing secret, salt = SHA-256(label || ct), info =
//! SHA-256(aad)) over the unchanged v1/v2 AAD. Mirrors the server's
//! `backend/shared/python_utils/chat_recovery_pq.py`.
use super::{Key, canonical_uuid, decode_url, decrypt_aead, hkdf_sha256, length_prefix, xwing};
use crate::error::{Error, Result};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

/// The hybrid version that stands beside a classical recovery version.
pub const HYBRID_VERSION_OFFSET: u8 = 2;

/// A chat's X-Wing recovery key: the seed stays on the device, the public key
/// (unpadded base64url, 1216 bytes) goes to the server as
/// `recovery_pq_public_key`.
pub struct RecoveryPqKeypair {
    /// The X-Wing decapsulation seed.
    pub seed: Key,
    /// The X-Wing public key, unpadded base64url.
    pub public_key: String,
}

/// Derive the X-Wing recovery key of `chat_id` at `key_version` from its chat key.
pub fn recovery_pq_keypair(
    chat_key: &[u8; 32],
    chat_id: &str,
    key_version: u32,
) -> Result<RecoveryPqKeypair> {
    if key_version == 0 {
        return Err(Error::Crypto);
    }
    let salt = Sha256::digest(b"openmates:chat-recovery-pq:v3");
    let mut info = Vec::new();
    length_prefix(&mut info, canonical_uuid(chat_id)?)?;
    info.extend(key_version.to_be_bytes());
    let seed = hkdf_sha256(chat_key, &salt, &info)?;
    let public_key = URL_SAFE_NO_PAD.encode(xwing::public_key(&seed));
    Ok(RecoveryPqKeypair { seed, public_key })
}

fn label(version: u8) -> Result<&'static [u8]> {
    match version {
        3 => Ok(b"openmates:chat-recovery-envelope:v3"),
        4 => Ok(b"openmates:chat-recovery-output:v4"),
        _ => Err(Error::Crypto),
    }
}

fn envelope_key(version: u8, shared: &[u8; 32], ct: &[u8], aad: &[u8]) -> Result<Key> {
    let mut salted = Sha256::new();
    salted.update(label(version)?);
    salted.update(ct);
    hkdf_sha256(shared, &salted.finalize(), &Sha256::digest(aad))
}

/// Open a recovery envelope that is either classical (`v == classical_version`)
/// or its hybrid counterpart (`v == classical_version + 2`). Everything else,
/// and any field set other than the version's exact four fields, is refused.
pub fn open_recovery_any(
    envelope: &serde_json::Value,
    chat_key: &[u8; 32],
    chat_id: &str,
    key_version: u32,
    aad: &[u8],
    classical_version: u8,
    max_payload: usize,
) -> Result<Zeroizing<Vec<u8>>> {
    let version = envelope.get("v").and_then(serde_json::Value::as_u64);
    if version == Some(u64::from(classical_version)) {
        let pair = super::recovery_keypair(chat_key, chat_id, key_version)?;
        return super::open_recovery_with_aad(
            envelope,
            &pair.private_key,
            aad,
            classical_version,
            max_payload,
        );
    }
    let hybrid = classical_version
        .checked_add(HYBRID_VERSION_OFFSET)
        .ok_or(Error::Crypto)?;
    if version != Some(u64::from(hybrid)) {
        return Err(Error::Crypto);
    }
    let object = envelope.as_object().ok_or(Error::Crypto)?;
    if object.len() != 4 {
        return Err(Error::Crypto);
    }
    let field = |name: &str| {
        object
            .get(name)
            .and_then(serde_json::Value::as_str)
            .ok_or(Error::Crypto)
    };
    let ct = decode_url(field("ct")?, xwing::CIPHERTEXT_LEN)?;
    let nonce = decode_url(field("nonce")?, 12)?;
    let ciphertext = decode_url(
        field("ciphertext")?,
        max_payload.checked_add(16).ok_or(Error::Crypto)?,
    )?;
    if ct.len() != xwing::CIPHERTEXT_LEN || nonce.len() != 12 || ciphertext.len() < 16 {
        return Err(Error::Crypto);
    }
    let pair = recovery_pq_keypair(chat_key, chat_id, key_version)?;
    let shared = xwing::decapsulate(&pair.seed, &ct)?;
    let key = envelope_key(hybrid, &shared, &ct, aad)?;
    decrypt_aead(&ciphertext, &key, &nonce, aad)
}

/// Seal a hybrid envelope (the server's side; used by tests and vectors).
#[cfg(test)]
pub(crate) fn seal_for_test(
    version: u8,
    plaintext: &[u8],
    public_key: &str,
    aad: &[u8],
) -> Result<serde_json::Value> {
    let public = URL_SAFE_NO_PAD
        .decode(public_key)
        .map_err(|_| Error::Crypto)?;
    let (shared, ct) = xwing::encapsulate(&public)?;
    let key = envelope_key(version, &shared, &ct, aad)?;
    let nonce = [7u8; 12];
    let ciphertext = super::encrypt_aead(plaintext, &key, &nonce, aad)?;
    Ok(serde_json::json!({
        "v": version,
        "ct": URL_SAFE_NO_PAD.encode(&ct),
        "nonce": URL_SAFE_NO_PAD.encode(nonce),
        "ciphertext": URL_SAFE_NO_PAD.encode(ciphertext),
    }))
}

#[cfg(test)]
mod tests;
