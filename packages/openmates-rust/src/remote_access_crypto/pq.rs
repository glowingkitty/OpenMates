//! Hybrid post-quantum layer for the Project remote-access handshake (plan
//! post-quantum-hybrid, P2 D7). The requester sends an X-Wing offer next to its
//! classical handshake inside the Project-key-encrypted bootstrap
//! (`requester_pq`); a current source answers with an X-Wing ciphertext
//! (`source_pq`) and both sides re-key the classical session with the X-Wing
//! secret. Secret as long as EITHER X25519 or ML-KEM-768 holds.
//!
//! Compatibility: an older source ignores `requester_pq` and answers
//! classically; that, and a classical requester, are accepted only before
//! [`CLASSICAL_ACCEPTED_UNTIL`]. A stripped `source_pq` never downgrades: the
//! source already holds the hybrid key, so the requester cannot open its result.
use super::{Handshake, HandshakeState, Identity, RemoteSession, Role, decode};
use crate::crypto::xwing;
use crate::error::{Error, Result};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

/// Version of the hybrid offer/answer wire objects.
pub const PQ_VERSION: u8 = 3;
/// Unix seconds (2027-04-01T00:00:00Z) from which classical-only remote access
/// is refused; same window as the OMDM2/OMTK2 dual-write (plan D-3).
pub const CLASSICAL_ACCEPTED_UNTIL: i64 = 1_806_537_600;
const MAX_PQ_JSON_BYTES: usize = 4096;
const SALT: &[u8] = b"openmates:project-remote-access-pq:v1";

/// Current unix seconds (wasm-safe clock) for the compatibility-window checks.
pub(crate) fn unix_now() -> i64 {
    // std's SystemTime panics on wasm32-unknown-unknown; web-time is wasm-only.
    #[cfg(not(target_arch = "wasm32"))]
    use std::time::{SystemTime, UNIX_EPOCH};
    #[cfg(target_arch = "wasm32")]
    use web_time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
}

/// Whether a classical-only exchange is still accepted at `now` (unix seconds).
pub fn classical_allowed(now: i64) -> bool {
    now < CLASSICAL_ACCEPTED_UNTIL
}

/// Requester's X-Wing offer (`requester_pq` in the bootstrap). The tag binds
/// the encapsulation key to the requester's classical handshake and identity.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PqOffer {
    pub version: u8,
    pub encapsulation_key: String,
    pub authentication_tag: String,
}

/// Source's X-Wing answer (`source_pq` in the result payload). The tag binds
/// the ciphertext to both classical handshakes and the offered key.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PqAnswer {
    pub version: u8,
    pub ciphertext: String,
    pub authentication_tag: String,
}

impl PqOffer {
    /// Parse untrusted offer JSON with a size bound and exact field lengths.
    ///
    /// # Errors
    /// `Error::Crypto` for oversized, malformed or wrong-version input.
    pub fn from_json(bytes: &[u8]) -> Result<Self> {
        if bytes.len() > MAX_PQ_JSON_BYTES {
            return Err(Error::Crypto);
        }
        let offer: Self = serde_json::from_slice(bytes)?;
        decode(
            &offer.encapsulation_key,
            xwing::PUBLIC_KEY_LEN,
            xwing::PUBLIC_KEY_LEN,
        )?;
        decode(&offer.authentication_tag, 32, 32)?;
        if offer.version != PQ_VERSION {
            return Err(Error::Crypto);
        }
        Ok(offer)
    }
}

impl PqAnswer {
    /// Parse untrusted answer JSON with a size bound and exact field lengths.
    ///
    /// # Errors
    /// `Error::Crypto` for oversized, malformed or wrong-version input.
    pub fn from_json(bytes: &[u8]) -> Result<Self> {
        if bytes.len() > MAX_PQ_JSON_BYTES {
            return Err(Error::Crypto);
        }
        let answer: Self = serde_json::from_slice(bytes)?;
        decode(
            &answer.ciphertext,
            xwing::CIPHERTEXT_LEN,
            xwing::CIPHERTEXT_LEN,
        )?;
        decode(&answer.authentication_tag, 32, 32)?;
        if answer.version != PQ_VERSION {
            return Err(Error::Crypto);
        }
        Ok(answer)
    }
}

/// The requester's pending X-Wing secret; erased on drop, never serializable.
pub struct PqOfferState {
    seed: Zeroizing<[u8; xwing::SEED_LEN]>,
    offer: PqOffer,
}
impl PqOfferState {
    /// The offer to send as `requester_pq`.
    pub fn offer(&self) -> PqOffer {
        self.offer.clone()
    }
}

fn digest_b64(value: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(value.as_bytes()))
}

fn mac(
    project_key: &[u8; 32],
    identity: &Identity,
    label: &str,
    values: &[serde_json::Value],
) -> Result<Hmac<Sha256>> {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(project_key).map_err(|_| Error::Crypto)?;
    mac.update(&identity.transcript(label, values)?);
    Ok(mac)
}

fn tag(
    project_key: &[u8; 32],
    identity: &Identity,
    label: &str,
    values: &[serde_json::Value],
) -> Result<[u8; 32]> {
    Ok(mac(project_key, identity, label, values)?
        .finalize()
        .into_bytes()
        .into())
}

/// Constant-time tag check (`Mac::verify_slice`).
fn verify_tag(
    project_key: &[u8; 32],
    identity: &Identity,
    label: &str,
    values: &[serde_json::Value],
    received: &str,
) -> Result<()> {
    let received = decode(received, 32, 32)?;
    mac(project_key, identity, label, values)?
        .verify_slice(&received)
        .map_err(|_| Error::Crypto)
}

/// Replace the classical session key with HKDF(classical key || X-Wing secret)
/// over a transcript of both handshakes, the offered key and the ciphertext.
fn rekey(
    session: &mut RemoteSession,
    requester: &str,
    source: &str,
    encapsulation_key: &str,
    ciphertext: &str,
    shared: &[u8; 32],
) -> Result<()> {
    if !session.sent.is_empty() || !session.received.is_empty() {
        return Err(Error::Crypto);
    }
    let info = Sha256::digest(session.identity.transcript(
        "PQ-TRANSCRIPT",
        &[
            json!(requester),
            json!(source),
            json!(digest_b64(encapsulation_key)),
            json!(digest_b64(ciphertext)),
        ],
    )?);
    let mut ikm = Zeroizing::new([0u8; 64]);
    ikm[..32].copy_from_slice(session.key.as_ref());
    ikm[32..].copy_from_slice(shared);
    session.key = crate::crypto::hkdf_sha256(ikm.as_ref(), SALT, &info)?;
    Ok(())
}

impl HandshakeState {
    /// Requester: create the X-Wing offer bound to this classical handshake.
    ///
    /// # Errors
    /// `Error::Crypto` when called on a source state.
    pub fn post_quantum_offer(&self) -> Result<PqOfferState> {
        if self.handshake.role != Role::Requester {
            return Err(Error::Crypto);
        }
        let seed = xwing::generate_seed();
        let encapsulation_key = URL_SAFE_NO_PAD.encode(xwing::public_key(&seed));
        let authentication_tag = URL_SAFE_NO_PAD.encode(tag(
            &self.project_key,
            &self.identity,
            "PQ-OFFER",
            &[json!(self.handshake.public_key), json!(encapsulation_key)],
        )?);
        Ok(PqOfferState {
            seed,
            offer: PqOffer {
                version: PQ_VERSION,
                encapsulation_key,
                authentication_tag,
            },
        })
    }

    /// Source: verify the requester's handshake and offer, encapsulate to the
    /// offered key and return the hybrid session plus the answer to send.
    ///
    /// # Errors
    /// `Error::Crypto` for a forged, mismatched or malformed handshake/offer.
    pub fn finish_hybrid(
        self,
        remote: &Handshake,
        offer: &PqOffer,
    ) -> Result<(RemoteSession, PqAnswer)> {
        if self.handshake.role != Role::Source || offer.version != PQ_VERSION {
            return Err(Error::Crypto);
        }
        verify_tag(
            &self.project_key,
            &self.identity,
            "PQ-OFFER",
            &[json!(remote.public_key), json!(offer.encapsulation_key)],
            &offer.authentication_tag,
        )?;
        let project_key = Zeroizing::new(*self.project_key);
        let source_public = self.handshake.public_key.clone();
        let mut session = self.finish(remote)?;
        let encapsulation_key = decode(
            &offer.encapsulation_key,
            xwing::PUBLIC_KEY_LEN,
            xwing::PUBLIC_KEY_LEN,
        )?;
        let (shared, ciphertext) = xwing::encapsulate(&encapsulation_key)?;
        let ciphertext = URL_SAFE_NO_PAD.encode(ciphertext);
        let authentication_tag = URL_SAFE_NO_PAD.encode(tag(
            &project_key,
            &session.identity,
            "PQ-ANSWER",
            &[
                json!(remote.public_key),
                json!(source_public),
                json!(digest_b64(&offer.encapsulation_key)),
                json!(ciphertext),
            ],
        )?);
        rekey(
            &mut session,
            &remote.public_key,
            &source_public,
            &offer.encapsulation_key,
            &ciphertext,
            &shared,
        )?;
        Ok((
            session,
            PqAnswer {
                version: PQ_VERSION,
                ciphertext,
                authentication_tag,
            },
        ))
    }

    /// Requester: finish with the source's answer. Without an answer (an older
    /// source) the classical session is returned only while
    /// [`classical_allowed`] holds at `now` (unix seconds).
    ///
    /// # Errors
    /// `Error::Crypto` for a forged or mismatched answer, or a classical
    /// answer after the compatibility window.
    pub fn finish_requester(
        self,
        remote: &Handshake,
        offer: PqOfferState,
        answer: Option<&PqAnswer>,
        now: i64,
    ) -> Result<RemoteSession> {
        if self.handshake.role != Role::Requester {
            return Err(Error::Crypto);
        }
        let Some(answer) = answer else {
            if !classical_allowed(now) {
                return Err(Error::Crypto);
            }
            return self.finish(remote);
        };
        if answer.version != PQ_VERSION {
            return Err(Error::Crypto);
        }
        let project_key = Zeroizing::new(*self.project_key);
        let requester_public = self.handshake.public_key.clone();
        let mut session = self.finish(remote)?;
        verify_tag(
            &project_key,
            &session.identity,
            "PQ-ANSWER",
            &[
                json!(requester_public),
                json!(remote.public_key),
                json!(digest_b64(&offer.offer.encapsulation_key)),
                json!(answer.ciphertext),
            ],
            &answer.authentication_tag,
        )?;
        let ciphertext = decode(
            &answer.ciphertext,
            xwing::CIPHERTEXT_LEN,
            xwing::CIPHERTEXT_LEN,
        )?;
        let shared = xwing::decapsulate(&offer.seed, &ciphertext)?;
        rekey(
            &mut session,
            &requester_public,
            &remote.public_key,
            &offer.offer.encapsulation_key,
            &answer.ciphertext,
            &shared,
        )?;
        Ok(session)
    }
}

#[cfg(test)]
mod tests;
