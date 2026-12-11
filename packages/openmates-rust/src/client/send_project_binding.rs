//! Explicit Project selection for a saved send. The current protocol admits
//! Project Focus in the user's turn and accepts private context afterwards.
//! Older servers still activate through their standalone REST route.
use super::plaintext::Plain;
use super::sync_capability::AsyncCryptoScope;
use super::transport::{Socket, send, send_plaintext, wait};
use super::*;

/// How long the server may take to store a new chat's key shell.
const CHAT_STORED_TIMEOUT: Duration = Duration::from_secs(20);

impl Client {
    /// Resolve the current encrypted default Focus without creating a chat or granting authority.
    pub(in crate::client) async fn prepare_project_turn_admission(
        &mut self,
        project: &str,
    ) -> Result<Plain<Value>> {
        let (project_id, _, focus) = self.projects().ensure_default_focus(project).await?;
        Ok(Plain::new(json!({
            "request_id": uuid::Uuid::new_v4().to_string(),
            "activation": {
                "project_id": project_id, "focus_id": focus.focus_id,
                "instruction": focus.instructions,
            },
        })))
    }

    /// Supply private context on the same socket after the server activated this
    /// turn's Focus. Inference admission is already running on the server.
    #[allow(clippy::too_many_arguments)] // The fields are the exact in-flight turn identity.
    pub(in crate::client) async fn deliver_admitted_project_context(
        &mut self,
        ws: &mut Socket,
        chat: &str,
        turn: &str,
        message: &str,
        text: &str,
        team: Option<&str>,
        admission: &Value,
        scope: &AsyncCryptoScope,
        cancel: &CancellationToken,
        inline: Option<super::send_inline_context::InlineContext>,
    ) -> Result<()> {
        let ack = tokio::select! {
            biased;
            _ = cancel.cancelled() => return Err(Error::Cancelled),
            accepted = wait(ws, "chat_turn_preflight_ack", "turn_id", turn) => accepted?,
        };
        scope.check_chat(self, chat)?;
        let project_id = required(&admission["activation"], "project_id")?;
        let focus_id = required(&admission["activation"], "focus_id")?;
        let request_id = required(admission, "request_id")?;
        let context_identity = json!({
            "chat_id": chat, "turn_id": turn, "message_id": message,
            "request_id": request_id, "team_id": team,
        });
        let project = &ack["project_focus"];
        if project["project_id"] != project_id || project["focus_id"] != focus_id {
            if matches!(
                ack["state"].as_str(),
                Some("ENQUEUED" | "RUNNING" | "TERMINAL" | "CONSUMED" | "FAILED")
            ) {
                return ws.restore_received("chat_turn_preflight_ack", ack);
            }
            return Err(Error::Protocol);
        }
        let activation_id = required(project, "activation_id")?.to_owned();
        ws.restore_received("chat_turn_preflight_ack", ack)?;
        if let Some(inline) = inline {
            // The context already travelled in the admission. The focus check
            // above still runs first, so an admission that activated another
            // focus fails exactly as it did with separate context frames.
            return self
                .settle_inline_phases(ws, &context_identity, &inline, scope, cancel)
                .await;
        }
        let mut routing = context_identity.clone();
        routing["phase"] = json!("routing");
        routing["context"] = json!({});
        send(ws, "chat_turn_context_ready", routing).await?;
        let loaded = self
            .scoped_project_context(chat, text, Some((project_id, &activation_id)))
            .await;
        scope.check_chat(self, chat)?;
        let mut context = match loaded {
            Ok(value) => Plain::new(value),
            Err(error) => {
                let mut failed = context_identity;
                failed["reason"] = json!("context_preparation_failed");
                send(ws, "chat_turn_context_failed", failed).await?;
                return Err(error);
            }
        };
        if cancel.is_cancelled() {
            return Err(Error::Cancelled);
        }
        super::send_inline_context::trim_details_context(&mut context)?;
        let mut details = context_identity;
        details["phase"] = json!("details");
        details["context"] = context.into_inner();
        send_plaintext(ws, "chat_turn_context_ready", details).await
    }

    /// Activate `project_id`'s default focus in chat `id` before the turn's
    /// context is collected.
    ///
    /// For a new chat the chat key shell is stored first (`encrypted_chat_metadata`,
    /// answered by `encrypted_metadata_stored`), because the server activates a
    /// Project focus only for an existing chat. The later admission still
    /// carries the same wrapped key and `created` (seconds), which the server
    /// accepts only when they match the stored shell field by field.
    ///
    /// # Errors
    /// [`Error::Cancelled`] on cancellation, [`Error::Offline`] when the chat is
    /// not stored in time, and the Project service errors (`Forbidden` for a
    /// Project the account cannot use).
    #[allow(clippy::too_many_arguments)] // One socket-bound step of the send; each value is turn state.
    pub(in crate::client) async fn bind_project_for_send(
        &mut self,
        ws: &mut Socket,
        id: &str,
        project_id: &str,
        new_chat: bool,
        wrapped: &str,
        created: u64,
        team: Option<&str>,
        cancel: &CancellationToken,
    ) -> Result<()> {
        if new_chat {
            let mut shell = json!({"chat_id":id,"encrypted_chat_key":wrapped,"created_at":created,"versions":{}});
            if let Some(team) = team {
                shell["team_id"] = json!(team);
            }
            send(ws, "encrypted_chat_metadata", shell).await?;
            tokio::select! {
                biased;
                _ = cancel.cancelled() => return Err(Error::Cancelled),
                stored = crate::platform::time::timeout(CHAT_STORED_TIMEOUT, wait(ws, "encrypted_metadata_stored", "chat_id", id)) => {
                    stored.map_err(|_| Error::Offline)??;
                }
            }
        }
        if cancel.is_cancelled() {
            return Err(Error::Cancelled);
        }
        self.projects().activate_focus(project_id, id).await?;
        Ok(())
    }
}
