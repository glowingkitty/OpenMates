//! Session-free Direct-chat key operations for the web Worker. The browser
//! holds its master key as an opaque `MasterCapability` and keeps HTTP in the
//! Worker, so these calls take and return the server's JSON bodies: identity
//! enrolment bodies, opening a chat key from a row (OMDM2 first, OMDM1 only
//! without the X-Wing key), sealing a new Direct chat (OMDM1 + OMDM2) and the
//! bounded OMDM2 upgrade steps. Same wire and rules as the native `Client`.
use super::open_chat::{CreateInputs, build_create_request};
use super::pq_upgrade::{Step, same_key, step};
use super::*;
use crate::crypto::master::MasterCapability;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;

/// The unlocked Direct-chat identity (X25519 plus optional X-Wing). No Debug.
pub struct DirectChatKeys {
    identity: DirectIdentity,
}

/// A sealed new Direct chat: the POST body and the generated chat key. No Debug.
pub struct NewDirectChat {
    pub chat_id: String,
    pub chat_key: Key,
    pub body: Value,
}

/// One bounded upgrade step for a chat row.
#[derive(Debug, PartialEq)]
pub enum UpgradePlan {
    /// Nothing to do (v2-only, not Direct, or no X-Wing key yet).
    Done,
    /// PUT `body` to `/v1/direct-chats/{chat}/key-envelopes/{own_hash}/v2`, then
    /// verify the returned chat and confirm.
    Seal {
        chat_id: String,
        own_hash: String,
        body: Value,
    },
    /// Both copies exist: verify, then POST confirm-v2.
    Confirm { chat_id: String },
}

fn backup(encrypted: &str) -> Result<String> {
    Ok(URL_SAFE_NO_PAD.encode(STANDARD.decode(encrypted).map_err(|_| Error::Crypto)?))
}

impl DirectChatKeys {
    /// The PUT bodies that complete enrolment, from the GET `key` record
    /// (`None` when absent): `{"identity": body|null, "pq": body|null}`. The
    /// caller PUTs `identity` to `/v1/account/chat-encryption-key` (on 409 it
    /// re-GETs and calls this again), then `pq` to `…/pq` (409 and an older
    /// server's 404 mean "keep v1"). Idempotent for an enrolled account.
    ///
    /// # Errors
    /// `Crypto` when the master capability cannot wrap the new secrets.
    pub async fn enrolment_bodies(
        record: Option<&Value>,
        master: &MasterCapability,
    ) -> Result<Value> {
        let mut identity = Value::Null;
        if record.is_none_or(|record| !record.is_object()) {
            use x25519_dalek::{PublicKey, StaticSecret};
            let secret = StaticSecret::random_from_rng(rand::rngs::OsRng);
            let public = PublicKey::from(&secret).to_bytes();
            let private = Zeroizing::new(URL_SAFE_NO_PAD.encode(secret.to_bytes()));
            let wrapped = backup(&master.encrypt_server_bytes(private.as_bytes()).await?)?;
            identity = json!({"version":1,"algorithm":"x25519-xsalsa20poly1305",
                "key_id":crypto::hex(&Sha256::digest(public)),
                "public_key":URL_SAFE_NO_PAD.encode(public),"encrypted_private_key":wrapped});
        }
        let enrolled =
            record.is_some_and(|record| record.get("pq_key_id").is_some_and(|id| !id.is_null()));
        let mut pq_body = Value::Null;
        if !enrolled {
            let (key_id, public, seed) = pq::new_pq_identity();
            let wrapped = backup(&master.encrypt_server_bytes(seed.as_bytes()).await?)?;
            pq_body = json!({"pq_key_id":key_id,"pq_public_key":public,
                "pq_encrypted_seed":wrapped,"pq_algorithm":pq::PQ_ALGORITHM});
        }
        Ok(json!({"identity":identity,"pq":pq_body}))
    }

    /// Unlock the identity from the server's `key` record. A damaged X-Wing
    /// backup only leaves v2 unopenable; v1 chats still open.
    ///
    /// # Errors
    /// `Crypto` for a mismatched or undecryptable X25519 identity.
    pub async fn recover(
        record: &Value,
        master: &MasterCapability,
        account_id: &str,
    ) -> Result<Self> {
        if account_id.is_empty() {
            return Err(Error::Authentication);
        }
        let identity = recover_identity_with_master(record, master, account_id.to_owned()).await?;
        Ok(Self { identity })
    }

    /// X25519 key ID (SHA-256 of the public key, hex).
    pub fn key_id(&self) -> &str {
        &self.identity.key_id
    }
    /// X25519 public key, base64url.
    pub fn public_key(&self) -> &str {
        &self.identity.public_key
    }
    /// X-Wing key ID once enrolled.
    pub fn pq_key_id(&self) -> Option<&str> {
        self.identity.pq.as_ref().map(|pq| pq.key_id.as_str())
    }
    /// SHA-256 of the account ID: this account's participant hash.
    pub fn own_hash(&self) -> String {
        sha256(&self.identity.owner)
    }

    /// Open the chat key of a Direct row for `team`: OMDM2 whenever this device
    /// holds the X-Wing key (a failing v2 copy is an error, never a v1 switch),
    /// otherwise the OMDM1 copy.
    ///
    /// # Errors
    /// `Forbidden` for a row that is not a two-party Direct chat of `team` with
    /// this account; `Crypto` for any envelope that does not open.
    pub fn open_chat_key(&self, team: &str, row: &Value) -> Result<Key> {
        let chat = required(row, "id")?;
        let own = self.own_hash();
        let participants = row["participant_user_hashes"]
            .as_array()
            .ok_or(Error::Forbidden)?;
        let wrong_team = row
            .get("team_id")
            .and_then(Value::as_str)
            .is_some_and(|id| !id.is_empty() && id != team)
            || row
                .get("hashed_team_id")
                .and_then(Value::as_str)
                .is_some_and(|hash| !hash.is_empty() && hash != sha256(team));
        if row["chat_visibility"] != "direct"
            || wrong_team
            || participants.len() != 2
            || !participants
                .iter()
                .all(|participant| participant.as_str().is_some_and(valid_key_id))
            || participants[0] == participants[1]
            || !participants
                .iter()
                .any(|participant| participant.as_str() == Some(own.as_str()))
        {
            return Err(Error::Forbidden);
        }
        self.identity.open_row(team, chat, &own, row)
    }

    /// Open one stored envelope (`OMDM1.`/`OMDM2.`) of a chat already known to
    /// belong to this account, for callers that hold no full row (key sync,
    /// merge checks). The envelope itself binds team, chat, recipient and key.
    ///
    /// # Errors
    /// `Crypto` for an envelope that does not open (an OMDM2 envelope needs the
    /// X-Wing key), `Invalid` for another prefix.
    pub fn open_envelope(&self, team: &str, chat: &str, envelope: &str) -> Result<Key> {
        let field = if envelope.starts_with("OMDM2.") {
            "encrypted_chat_key_v2"
        } else if envelope.starts_with("OMDM1.") {
            "encrypted_chat_key"
        } else {
            return Err(Error::Invalid("A Direct chat key envelope is required."));
        };
        let own = self.own_hash();
        self.identity
            .open_row(team, chat, &own, &serde_json::json!({ field: envelope }))
    }

    /// Seal a new Direct chat key for this account and the recipient (the
    /// member key projection from `GET /v1/teams/{team}/members/{hash}/chat-encryption-key`).
    ///
    /// # Errors
    /// `Invalid` for an own or malformed recipient hash or member key.
    pub fn seal_new_chat(
        &self,
        team: &str,
        recipient_hash: &str,
        recipient: &Value,
    ) -> Result<NewDirectChat> {
        let own = self.own_hash();
        if !valid_key_id(recipient_hash) {
            return Err(Error::Invalid("A Team ID and member hash are required."));
        }
        if recipient_hash == own {
            return Err(Error::Invalid("Choose another Team member to message."));
        }
        let chat_id = uuid::Uuid::new_v4().to_string();
        let chat_key = crypto::random_key();
        let own_pq = self.identity.pq.as_ref().map(|pq| {
            (
                pq.key_id.clone(),
                crate::crypto::xwing::public_key(&pq.seed).to_vec(),
            )
        });
        let body = build_create_request(&CreateInputs {
            team,
            chat_id: &chat_id,
            chat_key: &chat_key,
            own: (&own, &self.identity.key_id, &self.identity.public_key),
            own_pq,
            recipient_hash,
            recipient,
        })?;
        Ok(NewDirectChat {
            chat_id,
            chat_key,
            body,
        })
    }

    /// The server's created chat must be this Team's Direct chat and its
    /// projected copy for this account must open to `chat_key`.
    ///
    /// # Errors
    /// `Invalid` for mismatched metadata, `Crypto` when the key differs.
    pub fn verify_created(
        &self,
        team: &str,
        chat_id: &str,
        details: &Value,
        chat_key: &[u8; 32],
    ) -> Result<()> {
        if details["chat_visibility"] != "direct"
            || details["team_id"].as_str() != Some(team)
            || details["id"].as_str() != Some(chat_id)
        {
            return Err(Error::Invalid(
                "Direct chat creation returned mismatched metadata.",
            ));
        }
        let key = self.open_chat_key(team, details)?;
        if same_key(&key, chat_key) {
            Ok(())
        } else {
            Err(Error::Crypto)
        }
    }

    /// Next upgrade step for one cached Direct row (see `UpgradePlan`).
    ///
    /// # Errors
    /// `Crypto` when the v1 copy does not open or the seal fails.
    pub fn plan_upgrade(&self, team: &str, row: &Value) -> Result<UpgradePlan> {
        let Some(pq) = self.identity.pq.as_ref() else {
            return Ok(UpgradePlan::Done);
        };
        if row["chat_visibility"] != "direct" {
            return Ok(UpgradePlan::Done);
        }
        let chat = required(row, "id")?.to_owned();
        match step(row) {
            Step::Done => Ok(UpgradePlan::Done),
            Step::Confirm => Ok(UpgradePlan::Confirm { chat_id: chat }),
            Step::Seal => {
                let v1_key = self.open_chat_key(team, &pq_upgrade::v1_view(row))?;
                let own = self.own_hash();
                let public = crate::crypto::xwing::public_key(&pq.seed).to_vec();
                let envelope = pq::seal_direct(&v1_key, team, &chat, &own, &pq.key_id, &public)?;
                Ok(UpgradePlan::Seal {
                    chat_id: chat,
                    own_hash: own,
                    body: json!({"pq_key_id":pq.key_id,"encrypted_chat_key_v2":envelope}),
                })
            }
        }
    }

    /// Before confirming: the v2 copy of `v2_row` must open to exactly the v1
    /// key of `v1_row` (constant-time), else the v1 copy must stay.
    ///
    /// # Errors
    /// `Crypto` when either copy fails to open or the keys differ.
    pub fn verify_upgrade(&self, team: &str, v1_row: &Value, v2_row: &Value) -> Result<()> {
        let v1 = self.open_chat_key(team, &pq_upgrade::v1_view(v1_row))?;
        let v2 = self.open_chat_key(team, v2_row)?;
        if same_key(&v1, &v2) {
            Ok(())
        } else {
            Err(Error::Crypto)
        }
    }
}

#[cfg(test)]
#[path = "direct_web_tests.rs"]
mod tests;
