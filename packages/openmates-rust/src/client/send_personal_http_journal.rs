//! Durable request identities for the first-party Personal HTTPS transport.
//! Seal the exact prepared retry payload before the first admission attempt.
//! Contract: specifications/features/chats/specification.yml (idempotent send).
use super::*;
use crate::local_cache::{ByteStore, Durability};
use std::str;

#[cfg(test)]
#[path = "send_personal_http_journal_tests.rs"]
mod tests;

impl Client {
    /// Send from a native editor with a durable, encrypted retry record.
    /// A retry of the same editor revision reuses the turn, user message and
    /// ciphertext, even if the device stopped before the first response.
    ///
    /// # Errors
    /// Also returns `Conflict` while a different draft has an unresolved send.
    /// A rejected local save prevents dispatch and keeps the editor draft intact.
    pub async fn admit_durable_personal_text_https<S: ByteStore>(
        &mut self,
        store: &S,
        chat_id: &str,
        new_chat: bool,
        revision: u64,
        input: &str,
        cancel: &CancellationToken,
    ) -> Result<PersonalHttpTurnAdmission> {
        self.verify_private_operation()?;
        if self.team()?.is_some() {
            return Err(Error::Forbidden);
        }
        self.require_session()?;
        let chat = Uuid::parse_str(chat_id).map_err(|_| Error::Invalid("Invalid chat ID."))?;
        if chat.to_string() != chat_id || cancel.is_cancelled() {
            return Err(if cancel.is_cancelled() {
                Error::Cancelled
            } else {
                Error::Invalid("Invalid chat ID.")
            });
        }
        let name = self.personal_http_record_name(chat_id)?;
        let digest = sha256(input);
        let scope = AsyncCryptoScope::begin(self)?;
        scope.check_chat(self, chat_id)?;
        let _lock = store.lock(&name).map_err(|_| Error::Io)?;
        let saved = store.get(&name).map_err(|_| Error::Io)?;
        let mut restored = None;
        if let Some(saved) = saved {
            let ciphertext = str::from_utf8(&saved).map_err(|_| Error::Protocol)?;
            let mut record = decode_record(ciphertext, self.native_master_key()?)?;
            if record["chat_id"] != chat_id || record["schema"] != 1 || record["scope"] != name {
                return Err(Error::Protocol);
            }
            let same_edit =
                record["editor_revision"] == revision && record["input_digest"] == digest;
            if same_edit {
                scope.check_chat(self, chat_id)?;
                if cancel.is_cancelled() {
                    return Err(Error::Cancelled);
                }
                if let Some(receipt) = record.get_mut("receipt") {
                    return serde_json::from_value(receipt.take()).map_err(Error::from);
                }
                if record["new_chat"] != new_chat {
                    return Err(Error::Conflict);
                }
                restored = Some(read_prepared(&mut record)?);
            } else if record["receipt"]["state"] != "finished" {
                return Err(Error::Conflict);
            }
        }

        let needs_new_receipt = restored.is_some();
        let turn = match restored {
            Some(turn) => turn,
            None => {
                let turn = self
                    .prepare_personal_http_turn(
                        (!new_chat).then_some(chat_id),
                        new_chat.then_some(chat_id),
                        input,
                        cancel,
                    )
                    .await?;
                scope.check_chat(self, chat_id)?;
                let record = pending_record(&turn, new_chat, revision, &digest, &name);
                self.write_personal_http_record(store, &name, &record)?;
                turn
            }
        };
        let receipt = self
            .dispatch_personal_http_turn(turn, needs_new_receipt, cancel)
            .await?;
        scope.check_chat(self, chat_id)?;
        let record = Plain::new(json!({
            "schema": 1, "scope": name, "chat_id": chat_id, "editor_revision": revision,
            "input_digest": digest, "receipt": receipt,
        }));
        self.write_personal_http_record(store, &name, &record)?;
        Ok(receipt)
    }

    /// Record canonical settlement for the same durable editor attempt.
    /// The caller must complete the original recovery stage before retiring it.
    ///
    /// # Errors
    /// A differently scoped journal or turn cannot be retired.
    pub fn mark_durable_personal_text_https_settled<S: ByteStore>(
        &self,
        store: &S,
        chat_id: &str,
        turn_id: &str,
    ) -> Result<()> {
        let scope = AsyncCryptoScope::begin(self)?;
        scope.check_chat(self, chat_id)?;
        let name = self.personal_http_record_name(chat_id)?;
        let _lock = store.lock(&name).map_err(|_| Error::Io)?;
        let bytes = store
            .get(&name)
            .map_err(|_| Error::Io)?
            .ok_or(Error::Conflict)?;
        let ciphertext = str::from_utf8(&bytes).map_err(|_| Error::Protocol)?;
        let mut record = decode_record(ciphertext, self.native_master_key()?)?;
        if record["schema"] != 1
            || record["scope"] != name
            || record["chat_id"] != chat_id
            || record["receipt"]["chat_id"] != chat_id
            || record["receipt"]["turn_id"] != turn_id
        {
            return Err(Error::Conflict);
        }
        record["receipt"]["state"] = json!("finished");
        record["receipt"]["recovery_job_id"] = Value::Null;
        scope.check_chat(self, chat_id)?;
        self.write_personal_http_record(store, &name, &record)
    }

    fn personal_http_record_name(&self, chat_id: &str) -> Result<String> {
        let session = self.require_session()?;
        let binding = Plain::new(serde_json::to_string(&(
            self.base.as_str(),
            &session.session_id,
            chat_id,
        ))?);
        Ok(format!("personal-https-turn-{}", sha256(&binding)))
    }

    fn write_personal_http_record<S: ByteStore>(
        &self,
        store: &S,
        name: &str,
        record: &Value,
    ) -> Result<()> {
        let ciphertext = encode_record(record, self.native_master_key()?)?;
        store
            .put(name, ciphertext.as_bytes(), Durability::Now)
            .map_err(|_| Error::Io)
    }
}

fn pending_record(
    turn: &PreparedHttpTurn,
    new_chat: bool,
    revision: u64,
    digest: &str,
    scope: &str,
) -> Plain<Value> {
    Plain::new(json!({
        "schema": 1, "scope": scope, "chat_id": turn.chat_id, "editor_revision": revision,
        "input_digest": digest, "new_chat": new_chat,
        "turn_id": turn.turn_id, "message_id": turn.message_id, "body": *turn.body,
    }))
}

fn read_prepared(record: &mut Value) -> Result<PreparedHttpTurn> {
    let chat_id = required(record, "chat_id")?.to_owned();
    let turn_id = required(record, "turn_id")?.to_owned();
    let message_id = required(record, "message_id")?.to_owned();
    let body = Plain::new(record.get_mut("body").ok_or(Error::Protocol)?.take());
    if body["turn_id"] != turn_id || body["message"]["message_id"] != message_id {
        return Err(Error::Protocol);
    }
    Ok(PreparedHttpTurn {
        chat_id,
        turn_id,
        message_id,
        body,
    })
}

fn encode_record(record: &Value, key: &[u8; 32]) -> Result<String> {
    let data = Plain::new(serde_json::to_string(record)?);
    crypto::encrypt_combined(&data, key)
}

fn decode_record(ciphertext: &str, key: &[u8; 32]) -> Result<Plain<Value>> {
    let data = Plain::new(crypto::decrypt_combined(ciphertext, key)?);
    Ok(Plain::new(serde_json::from_str(&data)?))
}
