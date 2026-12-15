//! First-party Personal text admission on the authenticated HTTP transport.
//! Shared Rust core for watchOS; it reuses the saved-turn privacy and crypto stages.
//! Contract: specifications/features/chats/specification.yml (encrypted persistence).
use super::*;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[path = "send_personal_http_journal.rs"]
mod journal;

#[cfg(test)]
#[path = "send_personal_http_tests.rs"]
mod tests;

/// Scope and stable recovery identity returned after a durable Personal text send.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PersonalHttpTurnAdmission {
    /// Chat whose encrypted user message was admitted.
    pub chat_id: String,
    /// Immutable identity of the admitted turn.
    pub turn_id: String,
    /// Immutable message identity reused by retries.
    pub user_message_id: String,
    /// Processing or already finished.
    pub state: String,
    /// Stable completion job identity after inference dispatch.
    pub recovery_job_id: Option<String>,
    /// Canonical assistant identity reserved by dispatch or recovered on replay.
    pub assistant_message_id: Option<String>,
}

struct PreparedHttpTurn {
    chat_id: String,
    turn_id: String,
    message_id: String,
    body: Plain<Value>,
}

fn project_message(wire: &Value) -> Result<Value> {
    let role = required(wire, "role")?;
    if !matches!(role, "user" | "assistant" | "system") {
        return Err(Error::Protocol);
    }
    let mut message = json!({
        "message_id": required(wire, "message_id")?,
        "role": role,
        "content": required(wire, "content")?,
        "created_at": wire["created_at"].as_u64().ok_or(Error::Protocol)?,
    });
    if let Some(sender) = wire["sender_name"].as_str().filter(|name| !name.is_empty()) {
        message["sender_name"] = json!(sender);
    }
    Ok(message)
}

fn http_admission_body(wire: &Value) -> Result<Plain<Value>> {
    let inference = &wire["inference_request"];
    if !wire["team_id"].is_null()
        || inference["client_context_pending"] == true
        || !inference["active_focus_id"].is_null()
        || inference["embeds"]
            .as_array()
            .is_some_and(|rows| !rows.is_empty())
    {
        return Err(Error::Invalid(
            "This chat context requires the streaming transport.",
        ));
    }
    let encrypted = &wire["encrypted_user_message"];
    let mut body = Plain::new(json!({
        "turn_id": required(wire, "turn_id")?,
        "privacy_receipt_id": required(wire, "privacy_receipt_id")?,
        "privacy_generation": required(wire, "privacy_generation")?,
        "expected_messages_v": wire["expected_messages_v"].as_u64().ok_or(Error::Protocol)?,
        "chat_key_version": wire["chat_key_version"].as_u64().ok_or(Error::Protocol)?,
        "encrypted_chat_key": required(wire, "encrypted_chat_key")?,
        "recovery_public_key": required(wire, "recovery_public_key")?,
        "encrypted_content": required(encrypted, "encrypted_content")?,
        "message": project_message(&inference["message"])?,
    }));
    for field in ["encrypted_sender_name", "encrypted_pii_mappings"] {
        if let Some(value) = encrypted[field].as_str() {
            body[field] = json!(value);
        }
    }
    if let Some(metadata) = wire.get("encrypted_chat_metadata") {
        body["encrypted_chat_metadata"] = metadata.clone();
    }
    if let Some(restrictions) = inference.get("model_routing_restrictions") {
        body["model_routing_restrictions"] = restrictions.clone();
    }
    if let Some(history) = inference["message_history"].as_array() {
        let start = history.len().saturating_sub(50);
        let messages = Plain::new(
            history[start..]
                .iter()
                .map(project_message)
                .collect::<Result<Vec<_>>>()?,
        );
        body["history"] = Value::Array(messages.into_inner());
    }
    Ok(body)
}

fn renew_privacy_receipt(body: &mut Value, turn: &str, fresh: Value) -> Result<()> {
    let snapshot = turn_stages::accept_personal_snapshot(turn, fresh)?;
    if snapshot["privacy_generation"] != body["privacy_generation"] {
        return Err(Error::Conflict);
    }
    body["privacy_receipt_id"] = snapshot["receipt_id"].clone();
    Ok(())
}

impl Client {
    /// Admit a plain saved Personal text turn and return its exact HTTPS recovery identity.
    /// The normal session, privacy preparation and encrypted message format apply.
    ///
    /// # Errors
    /// Retries one ambiguous transport failure with the same turn and ciphertext.
    /// A failed write may have committed, so callers must reconcile it before
    /// starting another turn.
    pub async fn admit_personal_text_https(
        &mut self,
        chat_id: Option<&str>,
        input: &str,
        cancel: &CancellationToken,
    ) -> Result<PersonalHttpTurnAdmission> {
        let turn = self
            .prepare_personal_http_turn(chat_id, None, input, cancel)
            .await?;
        self.dispatch_personal_http_turn(turn, false, cancel).await
    }

    async fn prepare_personal_http_turn(
        &mut self,
        chat_id: Option<&str>,
        new_chat_id: Option<&str>,
        input: &str,
        cancel: &CancellationToken,
    ) -> Result<PreparedHttpTurn> {
        self.require_session()?;
        if self.team()?.is_some() {
            return Err(Error::Forbidden);
        }
        let options = SendOptions {
            reserved_ids: new_chat_id.map(|id| ReservedTurnIds {
                chat_id: Some(id.to_owned()),
                message_id: None,
            }),
            ..SendOptions::default()
        };
        self.validate_saved_send_request(chat_id, input, &options, cancel)?;
        let original = self
            .prepare_saved_turn_material(chat_id, &options, cancel)
            .await?;
        let scope = AsyncCryptoScope::begin(self)?;
        let chat = Uuid::parse_str(&original.id).map_err(|_| Error::Protocol)?;
        let path = format!("/v1/chats/{chat}/turns");
        let snapshot = self
            .request(
                Method::POST,
                &format!("{path}/{}/privacy", original.turn),
                None,
            )
            .await?;
        scope.check_chat(self, &original.id)?;
        let snapshot = turn_stages::accept_personal_snapshot(&original.turn, snapshot)?;
        let context = self
            .turn_snapshot_context(&original.id, None, snapshot, &scope)
            .await?;
        let stage = self.turn_text_stage(
            &context,
            &original.id,
            input,
            &original.existing,
            &options,
            cancel,
            original.generation,
            &scope,
        )?;
        let (wire, _) = self
            .finish_turn_admission(
                context,
                stage,
                &original.id,
                &original.turn,
                &original.message,
                input,
                &original.key,
                &original.wrapped,
                original.baseline,
                original.new_chat,
                cancel,
                original.generation,
                &options,
                false,
                None,
                None,
                &scope,
            )
            .await?;
        scope.check_chat(self, &original.id)?;
        Ok(PreparedHttpTurn {
            chat_id: original.id,
            turn_id: original.turn,
            message_id: original.message,
            body: http_admission_body(&wire)?,
        })
    }

    async fn refresh_personal_http_receipt(
        &mut self,
        turn: &mut PreparedHttpTurn,
        path: &str,
        scope: &AsyncCryptoScope,
        cancel: &CancellationToken,
    ) -> Result<()> {
        if cancel.is_cancelled() {
            return Err(Error::Cancelled);
        }
        scope.check_chat(self, &turn.chat_id)?;
        let fresh = self
            .request(
                Method::POST,
                &format!("{path}/{}/privacy", turn.turn_id),
                None,
            )
            .await?;
        scope.check_chat(self, &turn.chat_id)?;
        if cancel.is_cancelled() {
            return Err(Error::Cancelled);
        }
        renew_privacy_receipt(&mut turn.body, &turn.turn_id, fresh)
    }

    async fn dispatch_personal_http_turn(
        &mut self,
        mut turn: PreparedHttpTurn,
        restored: bool,
        cancel: &CancellationToken,
    ) -> Result<PersonalHttpTurnAdmission> {
        let scope = AsyncCryptoScope::begin(self)?;
        let chat = Uuid::parse_str(&turn.chat_id).map_err(|_| Error::Protocol)?;
        let path = format!("/v1/chats/{chat}/turns");
        if restored {
            self.refresh_personal_http_receipt(&mut turn, &path, &scope, cancel)
                .await?;
        }
        if cancel.is_cancelled() {
            return Err(Error::Cancelled);
        }
        scope.check_chat(self, &turn.chat_id)?;
        let result = match self
            .request_plaintext(Method::POST, &path, (*turn.body).clone())
            .await
        {
            Err(Error::Offline) => {
                self.refresh_personal_http_receipt(&mut turn, &path, &scope, cancel)
                    .await?;
                self.request_plaintext(Method::POST, &path, (*turn.body).clone())
                    .await?
            }
            result => result?,
        };
        scope.check_chat(self, &turn.chat_id)?;
        if cancel.is_cancelled() {
            return Err(Error::Cancelled);
        }
        let result: PersonalHttpTurnAdmission = serde_json::from_value(result)?;
        let valid_state = match result.state.as_str() {
            "processing" => result
                .recovery_job_id
                .as_deref()
                .zip(result.assistant_message_id.as_deref())
                .is_some_and(|(job, assistant)| {
                    Uuid::parse_str(job).is_ok() && Uuid::parse_str(assistant).is_ok()
                }),
            "finished" => result.recovery_job_id.is_none(),
            _ => false,
        };
        if !valid_state
            || result.chat_id != turn.chat_id
            || result.turn_id != turn.turn_id
            || result.user_message_id != turn.message_id
        {
            return Err(Error::Protocol);
        }
        Ok(result)
    }
}
