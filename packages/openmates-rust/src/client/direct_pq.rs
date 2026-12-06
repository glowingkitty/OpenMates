//! Post-quantum (v2) account identity and envelopes for Team Direct chats
//! (OMDM2) and rotated Team keys (OMTK2), over `crypto::pq_seal` (X-Wing +
//! AES-256-GCM). The X25519 identity and OMDM1/OMTK1 stay readable; v2 is
//! preferred whenever the server returns it (plan post-quantum-hybrid,
//! contract omdm2/omtk2/identity_v2). The X-Wing seed is the only new secret:
//! it is stored only master-wrapped (`pq_encrypted_seed`) and kept zeroized.
use super::*;
use crate::crypto::{pq_seal, xwing};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, Zeroizing};

/// Wire prefix of a v2 Direct-chat key envelope.
pub(crate) const DIRECT_PREFIX: &str = "OMDM2.";
/// Wire prefix of a v2 sealed Team key wrapper.
pub(crate) const TEAM_PREFIX: &str = "OMTK2.";
/// `pq_algorithm` of an enrolled account X-Wing key.
pub(crate) const PQ_ALGORITHM: &str = "xwing-d11";

/// The account X-Wing identity: its key ID and 32-byte seed. No Debug.
pub(crate) struct PqIdentity {
    pub key_id: String,
    pub seed: Zeroizing<[u8; xwing::SEED_LEN]>,
}

/// Recover the X-Wing identity from the account record when it is enrolled.
/// `decrypt` opens the master-wrapped backup (session key or native master).
///
/// # Errors
/// `Crypto` when the record names a pq key but the backup does not decrypt
/// to a seed whose public key hashes to `pq_key_id` (never silently ignored).
pub(crate) fn pq_identity_from_plaintext(
    record: &Value,
    plaintext: Option<&[u8]>,
) -> Result<Option<PqIdentity>> {
    let Some(key_id) = record.get("pq_key_id").and_then(Value::as_str) else {
        return Ok(None);
    };
    if record["pq_algorithm"] != PQ_ALGORITHM || key_id.len() != 64 {
        return Err(Error::Crypto);
    }
    let plaintext = plaintext.ok_or(Error::Crypto)?;
    let encoded = std::str::from_utf8(plaintext).map_err(|_| Error::Crypto)?;
    let raw = decode_exact(encoded, xwing::SEED_LEN)?;
    let mut seed = Zeroizing::new([0u8; xwing::SEED_LEN]);
    seed.copy_from_slice(&raw);
    let public = xwing::public_key(&seed);
    if pq_seal::key_id(&public) != key_id
        || record.get("pq_public_key").and_then(Value::as_str)
            != Some(URL_SAFE_NO_PAD.encode(public).as_str())
    {
        return Err(Error::Crypto);
    }
    Ok(Some(PqIdentity {
        key_id: key_id.to_owned(),
        seed,
    }))
}

/// A recipient's X-Wing public key and its ID from a public key projection,
/// `None` when that account has not enrolled one yet.
///
/// # Errors
/// `Crypto` for a malformed key or a key ID that does not match it.
pub(crate) fn recipient_pq_key(record: &Value) -> Result<Option<(String, Vec<u8>)>> {
    let (Some(key_id), Some(encoded)) = (
        record.get("pq_key_id").and_then(Value::as_str),
        record.get("pq_public_key").and_then(Value::as_str),
    ) else {
        return Ok(None);
    };
    let public = decode_exact(encoded, xwing::PUBLIC_KEY_LEN)?.to_vec();
    if pq_seal::key_id(&public) != key_id {
        return Err(Error::Crypto);
    }
    Ok(Some((key_id.to_owned(), public)))
}

/// base64url of exactly `len` bytes (`decode_url` alone only caps the length).
fn decode_exact(encoded: &str, len: usize) -> Result<Zeroizing<Vec<u8>>> {
    let bytes = crypto::decode_url(encoded, len)?;
    if bytes.len() != len {
        return Err(Error::Crypto);
    }
    Ok(bytes)
}

fn binding(parts: &[&str]) -> Vec<u8> {
    parts.join("\0").into_bytes()
}

/// Inner payload of OMDM2; field order is the wire order.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct DirectInner {
    v: u8,
    team_id: String,
    chat_id: String,
    recipient_hash: String,
    key_id: String,
    key: String,
}
impl Drop for DirectInner {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}

/// Inner payload of OMTK2; field order is the wire order.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct TeamInner {
    v: u8,
    team_id: String,
    team_key_epoch: u64,
    recipient_hash: String,
    key_id: String,
    key: String,
}
impl Drop for TeamInner {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}

fn key_of(encoded: &str) -> Result<Key> {
    let raw = decode_exact(encoded, 32)?;
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&raw);
    if key.iter().all(|byte| *byte == 0) {
        return Err(Error::Crypto);
    }
    Ok(key)
}

/// Seal a Direct chat key to a recipient's X-Wing key (OMDM2). The AAD and
/// the inner payload both bind Team, chat, recipient hash and pq key ID.
///
/// # Errors
/// `Crypto` for an all-zero key or an invalid recipient key.
pub(crate) fn seal_direct(
    raw_key: &[u8; 32],
    team: &str,
    chat: &str,
    recipient_hash: &str,
    pq_key_id: &str,
    public_key: &[u8],
) -> Result<String> {
    if raw_key.iter().all(|byte| *byte == 0) || pq_seal::key_id(public_key) != pq_key_id {
        return Err(Error::Crypto);
    }
    let inner = DirectInner {
        v: 2,
        team_id: team.to_owned(),
        chat_id: chat.to_owned(),
        recipient_hash: recipient_hash.to_owned(),
        key_id: pq_key_id.to_owned(),
        key: URL_SAFE_NO_PAD.encode(raw_key),
    };
    let plain = Zeroizing::new(serde_json::to_vec(&inner)?);
    pq_seal::seal(
        DIRECT_PREFIX,
        public_key,
        &binding(&[team, chat, recipient_hash, pq_key_id]),
        &plain,
    )
}

/// Open an OMDM2 envelope addressed to `identity` for this Team, chat and
/// recipient; every inner field must match the expected binding.
///
/// # Errors
/// `Crypto` for another recipient, chat or Team, or any tampering.
pub(crate) fn open_direct(
    envelope: &str,
    team: &str,
    chat: &str,
    recipient_hash: &str,
    identity: &PqIdentity,
) -> Result<Key> {
    let plain = pq_seal::open(
        DIRECT_PREFIX,
        &identity.seed,
        &binding(&[team, chat, recipient_hash, &identity.key_id]),
        envelope,
    )?;
    let inner: DirectInner = serde_json::from_slice(&plain).map_err(|_| Error::Crypto)?;
    if inner.v != 2
        || inner.team_id != team
        || inner.chat_id != chat
        || inner.recipient_hash != recipient_hash
        || inner.key_id != identity.key_id
    {
        return Err(Error::Crypto);
    }
    key_of(&inner.key)
}

/// Seal a rotated Team key to a member's X-Wing key (OMTK2).
///
/// # Errors
/// `Crypto` for an all-zero key or an invalid member key.
pub(crate) fn seal_team(
    key: &[u8; 32],
    team: &str,
    epoch: u64,
    member_hash: &str,
    pq_key_id: &str,
    public_key: &[u8],
) -> Result<String> {
    if key.iter().all(|byte| *byte == 0) || pq_seal::key_id(public_key) != pq_key_id {
        return Err(Error::Crypto);
    }
    let inner = TeamInner {
        v: 2,
        team_id: team.to_owned(),
        team_key_epoch: epoch,
        recipient_hash: member_hash.to_owned(),
        key_id: pq_key_id.to_owned(),
        key: URL_SAFE_NO_PAD.encode(key),
    };
    let plain = Zeroizing::new(serde_json::to_vec(&inner)?);
    pq_seal::seal(
        TEAM_PREFIX,
        public_key,
        &binding(&[team, &epoch.to_string(), member_hash, pq_key_id]),
        &plain,
    )
}

/// Open an OMTK2 wrapper for this Team, epoch and member.
///
/// # Errors
/// `Crypto` for another member, Team or epoch, or any tampering.
pub(crate) fn open_team(
    envelope: &str,
    team: &str,
    epoch: u64,
    own_hash: &str,
    identity: &PqIdentity,
) -> Result<Key> {
    let plain = pq_seal::open(
        TEAM_PREFIX,
        &identity.seed,
        &binding(&[team, &epoch.to_string(), own_hash, &identity.key_id]),
        envelope,
    )?;
    let inner: TeamInner = serde_json::from_slice(&plain).map_err(|_| Error::Crypto)?;
    if inner.v != 2
        || inner.team_id != team
        || inner.team_key_epoch != epoch
        || inner.recipient_hash != own_hash
        || inner.key_id != identity.key_id
    {
        return Err(Error::Crypto);
    }
    key_of(&inner.key)
}

/// A fresh X-Wing identity for enrolment: (pq_key_id, base64url public key,
/// base64url seed). The seed string is zeroized by the caller after wrapping.
pub(crate) fn new_pq_identity() -> (String, String, Zeroizing<String>) {
    let seed = xwing::generate_seed();
    let public = xwing::public_key(&seed);
    (
        pq_seal::key_id(&public),
        URL_SAFE_NO_PAD.encode(public),
        Zeroizing::new(URL_SAFE_NO_PAD.encode(seed.as_ref())),
    )
}

/// Announce that this client reads v2 envelopes (`pq-envelopes-v2`), so the
/// server stops counting the account as having a legacy reader. Native builds
/// only (CLI, TUI, Apple): the web shell still opens Direct chats in
/// TypeScript (OMDM1 only), so its wasm requests must keep looking legacy or
/// the server could retire a v1 copy that the web app still needs.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn pq_capability(
    req: crate::platform::http::RequestBuilder,
) -> crate::platform::http::RequestBuilder {
    req.header("X-OpenMates-Client-Capabilities", "pq-envelopes-v2")
}
/// wasm: no capability until the web shell reads v2 through the core.
#[cfg(target_arch = "wasm32")]
pub(crate) fn pq_capability(
    req: crate::platform::http::RequestBuilder,
) -> crate::platform::http::RequestBuilder {
    req
}

/// Test helper for other modules: the key ID of the identity recovered from
/// an enrolment body and its decrypted seed backup.
#[cfg(test)]
pub(crate) fn pq_identity_for_tests(record: &Value, plaintext: &[u8]) -> String {
    pq_identity_from_plaintext(record, Some(plaintext))
        .expect("valid enrolment")
        .expect("enrolled")
        .key_id
}

#[cfg(test)]
#[path = "direct_pq_tests.rs"]
mod tests;
