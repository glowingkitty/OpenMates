//! Socket-free voice-call turn preparation for the web shared Worker. The page
//! sends the frames on its one main socket; the core builds them. A call
//! prepares the text-independent half during capture and commits
//! the text-dependent half on the final transcript. Wraps the sans-IO stages of
//! `send_turn_stages.rs`, so the payload equals the socket path's.
//! Voice admission requires `turn_id == message_id`, so one id serves both.
use super::turn_stages::{
    TurnSnapshotContext, accept_personal_snapshot, personal_snapshot_request,
};
use super::*;

/// Text-independent half of a voice turn. Holds decrypted private context in
/// zeroizing fields; not Clone, not Serialize, no Debug. Dropping it is the
/// discard: it emits nothing and wipes the context.
pub(in crate::client) struct PreparedVoiceTurn {
    chat_id: String,
    turn_id: String,
    generation: u64,
    context: TurnSnapshotContext,
    /// The call negotiated the existing two-phase Project context protocol.
    pub(in crate::client) defer_project_context: bool,
}

/// Result of committing the final transcript. Nothing has been sent: the page
/// sends `admit` as `chat_turn_admit` and writes `user_message` locally.
pub(in crate::client) struct CommittedVoiceTurn {
    /// Payload of the `chat_turn_admit` frame (wipes on drop).
    pub(in crate::client) admit: Plain<Value>,
    /// The encrypted user message object, for the later local row write.
    pub(in crate::client) user_message: Plain<Value>,
    /// Whether the turn asks for an AI reply.
    pub(in crate::client) wait_ai: bool,
    pub(in crate::client) project_context:
        Option<super::super::voice_turn_public::VoiceTurnProjectContext>,
}

impl Client {
    /// The `personal_send_context_snapshot` request (purpose "send") the page
    /// sends for `turn_id`; returns its request id and frame payload.
    pub(in crate::client) fn voice_turn_snapshot_frame(
        &self,
        _chat_id: &str,
        turn_id: &str,
    ) -> (String, Value) {
        personal_snapshot_request(turn_id)
    }

    /// Validate the snapshot result and run the text-independent stage.
    ///
    /// # Errors
    /// `Error::Invalid` for a Team chat (voice calls are personal only);
    /// `Error::Protocol` for a result of another request, turn, or an
    /// unsuccessful/unchanged snapshot; scope errors when the owner changed.
    pub(in crate::client) async fn prepare_voice_turn(
        &self,
        chat_id: &str,
        turn_id: &str,
        request_id: &str,
        snapshot_result: Value,
    ) -> Result<PreparedVoiceTurn> {
        if self.team()?.is_some() {
            return Err(Error::Invalid(
                "Voice calls are only available in personal chats.",
            ));
        }
        let snapshot_result = Plain::new(snapshot_result);
        if text(&snapshot_result, "request_id") != request_id {
            return Err(Error::Protocol);
        }
        let scope = AsyncCryptoScope::begin(self)?;
        scope.check_chat(self, chat_id)?;
        let snapshot = accept_personal_snapshot(turn_id, snapshot_result.into_inner())?;
        let context = self
            .turn_snapshot_context(chat_id, None, snapshot, &scope)
            .await?;
        Ok(PreparedVoiceTurn {
            chat_id: chat_id.into(),
            turn_id: turn_id.into(),
            generation: self.generation,
            context,
            defer_project_context: false,
        })
    }

    /// `commit_voice_turn` with the chat key, its server wrapper, the messages
    /// version baseline, the new-chat flag and the PII mapping history all
    /// derived from the client's own state exactly as the socket path's
    /// `prepare_saved_turn_transport` does, so no key material crosses a shell
    /// boundary. Sends nothing and needs no socket.
    ///
    /// # Errors
    /// As `commit_voice_turn`, plus key-material errors of the chat.
    pub(in crate::client) async fn commit_voice_turn_from_state(
        &mut self,
        prepared: PreparedVoiceTurn,
        final_text: &str,
        created_at: Option<u64>,
        options: &SendOptions,
    ) -> Result<CommittedVoiceTurn> {
        self.verify_private_operation()?;
        let id = prepared.chat_id.clone();
        // The call bootstrap admits its chat into this client (`admit_chat`:
        // row, key wrapper, messages_v, bounded history) before its first
        // turn is built. A call outlives chat navigation, and a later sync or
        // chat switch may replace the client's rows without the call chat
        // (TASK-5052). Re-admit it from the server's own row before refusing:
        // that loads the stored key wrapper, never mints one. An unknown or
        // keyless row after re-admission would mint a fresh chat key for an
        // existing chat, so the voice path still refuses then.
        if !self.voice_turn_chat_ready(&id) {
            self.readmit_voice_turn_chat(&id).await;
        }
        if !self.has_voice_turn_chat_key(&id) {
            return Err(Error::Unavailable {
                code: "voice_turn_chat_unknown",
                reason: "VOICE_TURN_REQUIRES_STORED_CHAT_KEY",
            });
        }
        let details = self.chats.get(&id).cloned();
        let baseline = details
            .as_ref()
            .and_then(|d| d["messages_v"].as_u64())
            .unwrap_or(0);
        // A chat with messages needs its previous history in the admission
        // (web: `prepareSavedPersonalAdmissionHistory`). Without it the server
        // asks the page for history, which only the legacy path can answer.
        if baseline > 0 && self.history.get(&id).is_none_or(Vec::is_empty) {
            return Err(Error::Unavailable {
                code: "voice_turn_history_missing",
                reason: "VOICE_TURN_REQUIRES_PREVIOUS_HISTORY",
            });
        }
        let wrapping = self.wrapping_capability().await?;
        let new_chat = details.as_ref().is_none_or(super::super::sync::draft_only);
        let (key, wrapped) = self
            .turn_chat_material_with_capability(details.as_ref(), &wrapping)
            .await?;
        let mut existing = Plain::new(vec![]);
        for row in self.history.get(&id).into_iter().flatten() {
            let mappings = Plain::new(decrypt_optional(row, "encrypted_pii_mappings", &key)?);
            if !mappings.is_empty() {
                let mappings: Vec<Value> = serde_json::from_str(&mappings)?;
                existing.extend(mappings)
            }
        }
        self.commit_voice_turn(
            prepared, final_text, created_at, &key, &wrapped, baseline, new_chat, &existing,
            options,
        )
        .await
    }

    /// The committed turn's encrypted user row joins this client's history
    /// (ciphertext only), like the page's optimistic row: the next turn's AI
    /// history must hold it, and the server echoes no row to the sender.
    /// Skipped when the message id is already known.
    fn remember_voice_user_row(&mut self, chat_id: &str, turn_id: &str, user_message: &Value) {
        let rows = self.history.entry(chat_id.to_owned()).or_default();
        if rows
            .iter()
            .any(|row| row["message_id"] == turn_id || row["client_message_id"] == turn_id)
        {
            return;
        }
        let mut row = user_message.clone();
        row["message_id"] = json!(turn_id);
        rows.push(row);
        // The server stores the spoken turn in a background task.
        self.note_unstored_row(chat_id, turn_id);
    }

    /// The chat row holds its key wrapper and, once it has messages, the
    /// history the admission must carry.
    fn voice_turn_chat_ready(&self, chat_id: &str) -> bool {
        if !self.has_voice_turn_chat_key(chat_id) {
            return false;
        }
        let messages = self
            .chats
            .get(chat_id)
            .and_then(|row| row["messages_v"].as_u64())
            .unwrap_or(0);
        messages == 0
            || self
                .history
                .get(chat_id)
                .is_some_and(|rows| !rows.is_empty())
    }

    /// Loads the call chat again from the server: its stored row with the key
    /// wrapper and its bounded history, as `admit_chat` does, but without
    /// selecting it, so the chat the user is reading stays the active one. A
    /// failure leaves the state unchanged; the caller's refusal then reports
    /// the precise missing piece.
    async fn readmit_voice_turn_chat(&mut self, chat_id: &str) {
        if self.require_canonical_read_profile().is_err() {
            return;
        }
        // The refusal that follows names the missing piece; the load error
        // itself carries nothing further the page may show.
        let _ = self
            .open_chat_live_with_first_page(chat_id, None, None, false)
            .await;
    }

    fn has_voice_turn_chat_key(&self, chat_id: &str) -> bool {
        self.chats
            .get(chat_id)
            .and_then(|row| row["encrypted_chat_key"].as_str())
            .is_some_and(|key| !key.is_empty())
    }

    /// Run the text-dependent stage for the final transcript and build the
    /// `chat_turn_admit` payload without sending anything. The scope is begun
    /// afresh here (no socket is needed to obtain it); the generation captured
    /// at prepare time must still match. `created_at` (seconds) is the time the
    /// page gave its optimistic row; the admitted row carries the same time so
    /// the local and canonical rows agree, as on the TypeScript send path.
    /// `None` stamps the commit time.
    ///
    /// # Errors
    /// `Error::Invalid` when `options.project_id` is set (no Project bind
    /// without a socket) or `options.voice_call` is missing/for another turn;
    /// `Error::Cancelled` when the client generation changed since prepare.
    #[allow(clippy::too_many_arguments)] // mirrors the socket path's turn inputs
    pub(in crate::client) async fn commit_voice_turn(
        &mut self,
        prepared: PreparedVoiceTurn,
        final_text: &str,
        created_at: Option<u64>,
        key: &[u8; 32],
        wrapped: &str,
        baseline: u64,
        new_chat: bool,
        existing: &[Value],
        options: &SendOptions,
    ) -> Result<CommittedVoiceTurn> {
        if options.project_id.is_some() {
            return Err(Error::Invalid("Voice turns cannot bind a Project."));
        }
        match &options.voice_call {
            Some(call) if call.turn_id == prepared.turn_id => {}
            _ => return Err(Error::Invalid("A voice turn needs its voice call fields.")),
        }
        let PreparedVoiceTurn {
            chat_id,
            turn_id,
            generation,
            context,
            defer_project_context,
        } = prepared;
        if self.generation != generation {
            return Err(Error::Cancelled);
        }
        let scope = AsyncCryptoScope::begin(self)?;
        scope.check_chat(self, &chat_id)?;
        let cancel = CancellationToken::new();
        let mut stage = self.turn_text_stage(
            &context, &chat_id, final_text, existing, options, &cancel, generation, &scope,
        )?;
        if let Some(created) = created_at.filter(|created| *created > 0) {
            stage.created = created;
        }
        // A saved chat's authoritative Focus is resolved by the deferred
        // read. The local encrypted display state can lag a Focus change.
        let use_deferred_context = defer_project_context && !new_chat && stage.wait_ai;
        let deferred_request_id = use_deferred_context.then(|| uuid::Uuid::new_v4().to_string());
        let personal_catalog_chars = context.personal_chars;
        let (admit, turn) = self
            .finish_turn_admission(
                context,
                stage,
                &chat_id,
                &turn_id,
                &turn_id,
                final_text,
                key,
                wrapped,
                baseline,
                new_chat,
                &cancel,
                generation,
                options,
                false,
                None,
                deferred_request_id.as_deref(),
                &scope,
            )
            .await?;
        let project_context = deferred_request_id.map(|request_id| {
            let inference = &admit["inference_request"];
            super::super::voice_turn_public::VoiceTurnProjectContext {
                identity: json!({"chat_id":chat_id,"turn_id":turn_id,"message_id":turn_id,
                    "request_id":request_id,"team_id":null}),
                scope,
                final_text: Plain::new(text(&inference["message"], "content").to_owned()),
                personal_catalog: Plain::new(
                    inference["memory_catalog"]
                        .as_array()
                        .cloned()
                        .unwrap_or_default(),
                ),
                personal_catalog_chars,
            }
        });
        let user_message = Plain::new(admit["encrypted_user_message"].clone());
        self.remember_voice_user_row(&chat_id, &turn_id, &user_message);
        Ok(CommittedVoiceTurn {
            admit,
            user_message,
            wait_ai: turn.wait_ai,
            project_context,
        })
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[path = "voice_turn_tests.rs"]
mod tests;
