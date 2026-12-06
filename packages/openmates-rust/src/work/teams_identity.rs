//! Direct-chat identity publication that npm performs around Team list/show
//! (`ensureDirectChatIdentity`). Child of `teams` so it shares its transport.
use super::*;

impl Teams<'_> {
    /// npm `ensureDirectChatIdentity`: keep the account's Direct-chat X25519
    /// identity enrolled. An existing record is left as-is; otherwise a fresh
    /// key pair is generated locally and only its master-key backup is stored.
    pub async fn ensure_direct_chat_identity(&mut self) -> Result<()> {
        if let Some(record) = self.direct_identity_record().await? {
            return self.ensure_pq_identity(&record).await;
        }
        use x25519_dalek::{PublicKey, StaticSecret};
        let secret = StaticSecret::random_from_rng(rand::rngs::OsRng);
        let public = PublicKey::from(&secret).to_bytes();
        let private = zeroize::Zeroizing::new(URL_SAFE_NO_PAD.encode(secret.to_bytes()));
        let master = self.master()?;
        let backup = legacy_encrypt(private.as_bytes(), &master)?;
        let backup = URL_SAFE_NO_PAD.encode(STANDARD.decode(backup).map_err(|_| Error::Crypto)?);
        let key_id = {
            use sha2::{Digest, Sha256};
            crypto::hex(&Sha256::digest(public))
        };
        let record = json!({"version":1,"algorithm":"x25519-xsalsa20poly1305","key_id":key_id,
            "public_key":URL_SAFE_NO_PAD.encode(public),"encrypted_private_key":backup});
        match self
            .call(Method::PUT, "/v1/account/chat-encryption-key", Some(record))
            .await
        {
            // The record just written has no X-Wing key yet: add it directly.
            Ok(_) => self.ensure_pq_identity(&json!({})).await,
            // Another device enrolled concurrently; its record is authoritative.
            Err(Error::Conflict) => match self.direct_identity_record().await? {
                Some(record) => self.ensure_pq_identity(&record).await,
                None => Err(Error::Invalid(
                    "Account chat encryption key enrollment conflicted. Retry.",
                )),
            },
            Err(error) => Err(error),
        }
    }
    /// Add the account's X-Wing key once (plan post-quantum-hybrid,
    /// identity_v2): the seed is generated here, only its master-key backup
    /// leaves the device and the X25519 record is never touched. A server
    /// without the route (older self-hosted release, 404) keeps the account
    /// on v1 envelopes; a concurrent enrolment by another device wins (409).
    async fn ensure_pq_identity(&mut self, record: &Value) -> Result<()> {
        if record.get("pq_key_id").is_some_and(|id| !id.is_null()) {
            return Ok(());
        }
        let (pq_key_id, pq_public_key, seed) = crate::client::new_pq_identity();
        let master = self.master()?;
        let backup = legacy_encrypt(seed.as_bytes(), &master)?;
        let backup = URL_SAFE_NO_PAD.encode(STANDARD.decode(backup).map_err(|_| Error::Crypto)?);
        let body = json!({"pq_key_id":pq_key_id,"pq_public_key":pq_public_key,
            "pq_encrypted_seed":backup,"pq_algorithm":"xwing-d11"});
        match self
            .call(
                Method::PUT,
                "/v1/account/chat-encryption-key/pq",
                Some(body),
            )
            .await
        {
            Ok(_) | Err(Error::Conflict) => Ok(()),
            Err(Error::Invalid("The requested item is unavailable.")) => Ok(()),
            Err(error) => Err(error),
        }
    }
    async fn direct_identity_record(&mut self) -> Result<Option<Value>> {
        match self
            .call(Method::GET, "/v1/account/chat-encryption-key", None)
            .await
        {
            Ok(value) => Ok(value.get("key").filter(|k| k.is_object()).cloned()),
            // The legacy route answers 404 for an account without a record.
            Err(Error::Invalid("The requested item is unavailable.")) => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// npm `listTeams`: the caller's Teams, publishing the Direct-chat
    /// identity first whenever the account belongs to at least one Team.
    pub async fn list_published(&mut self) -> Result<Vec<Value>> {
        let teams = self.list().await?;
        if !teams.is_empty() {
            self.ensure_direct_chat_identity().await?;
        }
        Ok(teams)
    }
}

#[cfg(test)]
#[path = "teams_identity_tests.rs"]
mod tests;
