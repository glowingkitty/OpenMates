//! Pairing approver (authorizer) role for native shells: the shell only relays
//! messages and holds the non-secret [`ApproverPairing`]; context creation, the
//! v2/v3 choice, OPAQUE identities and bundle sealing all happen here.
//!
//! The version follows the relay: a valid `receiver_pq_public_key` selects v3
//! (`seal_pair_bundle_v3`); none selects v2, which stays byte-identical to the
//! original native derivation (HKDF-SHA256(ikm = session key, salt =
//! SHA-256(ctx), info = `openmates-pair-v2/bundle`), AES-256-GCM, AAD = ctx).
use super::{
    OpaqueIdentifiers, PairBundle, PairContextFields, create_pair_context, create_pair_context_v3,
    pair_pq_key_id, seal_pair_bundle_v3, v3::validate_context_v3, validate_context,
};
use crate::{
    crypto,
    error::{Error, Result},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

/// Non-secret approver state of one pairing attempt (context, version, offered key).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApproverPairing {
    version: u8,
    context: String,
    receiver_pq_public_key: Option<String>,
}

/// Sealed bundle plus the version to post with the OPAQUE response message.
/// `pq_ct` is set for v3 only. Contains no secret in the clear.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApproverSeal {
    /// Negotiated version (2 or 3).
    pub protocol_version: u8,
    /// AES-256-GCM ciphertext (base64url).
    pub encrypted_bundle: String,
    /// 12-byte nonce (base64url).
    pub iv: String,
    /// X-Wing ciphertext (base64url) for v3, absent for v2.
    pub pq_ct: Option<String>,
}

impl ApproverPairing {
    /// Create the context for `fields`; `receiver_pq_public_key` is the relay's
    /// offered X-Wing key (v3) or `None` (v2).
    ///
    /// # Errors
    /// `Error::Invalid` for invalid fields; `Error::Crypto` when an offered key
    /// is not canonical base64url of 1216 bytes (never silently downgraded).
    pub fn new(fields: &PairContextFields, receiver_pq_public_key: Option<&str>) -> Result<Self> {
        match receiver_pq_public_key {
            Some(key) => {
                let key_id = pair_pq_key_id(key)?;
                Ok(Self {
                    version: 3,
                    context: create_pair_context_v3(fields, &key_id)?,
                    receiver_pq_public_key: Some(key.to_owned()),
                })
            }
            None => Ok(Self {
                version: 2,
                context: create_pair_context(fields)?,
                receiver_pq_public_key: None,
            }),
        }
    }

    /// Rebuild the state from a previously returned `context` and the offered key,
    /// so a stateless shell can hand both back for the seal step.
    ///
    /// # Errors
    /// `Error::Crypto` when the context is not canonical for the version implied
    /// by `receiver_pq_public_key`, or the key does not match the context's key id.
    pub fn restore(context: &str, receiver_pq_public_key: Option<&str>) -> Result<Self> {
        match receiver_pq_public_key {
            Some(key) => {
                let (_, key_id) = validate_context_v3(context)?;
                if pair_pq_key_id(key)? != key_id {
                    return Err(Error::Crypto);
                }
                Ok(Self {
                    version: 3,
                    context: context.to_owned(),
                    receiver_pq_public_key: Some(key.to_owned()),
                })
            }
            None => {
                validate_context(context)?;
                Ok(Self {
                    version: 2,
                    context: context.to_owned(),
                    receiver_pq_public_key: None,
                })
            }
        }
    }

    /// Negotiated protocol version (2 or 3).
    pub fn protocol_version(&self) -> u8 {
        self.version
    }

    /// Canonical context string; also the OPAQUE user identifier.
    pub fn context(&self) -> &str {
        &self.context
    }

    /// OPAQUE identities of the negotiated version.
    ///
    /// # Errors
    /// `Error::Crypto` when the context is not canonical.
    pub fn identifiers(&self) -> Result<OpaqueIdentifiers> {
        if self.version == 3 {
            return OpaqueIdentifiers::pairing_v3(&self.context);
        }
        validate_context(&self.context)?;
        Ok(OpaqueIdentifiers {
            client: format!("openmates-pair-v2/client/{}", self.context),
            server: format!("openmates-pair-v2/server/{}", self.context),
        })
    }

    /// Seal `bundle` (its `protocol_version` is set to the negotiated one) with the
    /// base64url OPAQUE `session_key` from `finish_server_login`.
    ///
    /// # Errors
    /// `Error::Crypto` for a bad session key, a bundle for another user, or any
    /// KEM/AEAD failure.
    pub fn seal_bundle(&self, session_key: &str, mut bundle: PairBundle) -> Result<ApproverSeal> {
        bundle.protocol_version = self.version;
        if let Some(public_key) = &self.receiver_pq_public_key {
            let sealed = seal_pair_bundle_v3(&self.context, session_key, public_key, &bundle)?;
            return Ok(ApproverSeal {
                protocol_version: 3,
                encrypted_bundle: sealed.encrypted_bundle,
                iv: sealed.iv,
                pq_ct: Some(sealed.pq_ct),
            });
        }
        let mut iv = [0u8; 12];
        rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut iv);
        self.seal_v2(session_key, &bundle, &iv)
    }

    pub(super) fn seal_v2(
        &self,
        session_key: &str,
        bundle: &PairBundle,
        iv: &[u8; 12],
    ) -> Result<ApproverSeal> {
        let fields = validate_context(&self.context)?;
        bundle.validate(&fields.authorizer_user_id, 2)?;
        let session = crypto::decode_url(session_key, 64)?;
        if session.len() != 64 {
            return Err(Error::Crypto);
        }
        let salt = Sha256::digest(self.context.as_bytes());
        let key = crypto::hkdf_sha256(&session, &salt, b"openmates-pair-v2/bundle")?;
        let plaintext = Zeroizing::new(serde_json::to_vec(bundle).map_err(|_| Error::Crypto)?);
        let sealed = crypto::encrypt_aead(&plaintext, &key, iv, self.context.as_bytes())?;
        Ok(ApproverSeal {
            protocol_version: 2,
            encrypted_bundle: URL_SAFE_NO_PAD.encode(sealed),
            iv: URL_SAFE_NO_PAD.encode(iv),
            pq_ct: None,
        })
    }
}
