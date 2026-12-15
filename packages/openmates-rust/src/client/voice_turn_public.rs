//! Public facade of the voice-call turn split for shells that own the socket
//! (the web shared Worker + page). Browser binding glue; mirrors nothing in
//! npm. Begin builds the snapshot frame, prepare consumes the snapshot result,
//! commit returns the `chat_turn_admit` payload; sends nothing. Chat key,
//! wrapper and baseline are derived inside the core, never passed by a shell.
//! Spec: `specifications/features/voice-calls`.
use super::send::voice_turn::PreparedVoiceTurn;
use super::{Client, Error, Result, SendOptions, VoiceCallTurn, VoiceHeardBoundary};
use super::{plaintext::Plain, sync_capability::AsyncCryptoScope};
use serde_json::{Value, json};

/// Snapshot request the page must send on its socket.
pub struct VoiceTurnFrame {
    /// Request id the snapshot result must echo.
    pub request_id: String,
    /// Payload of the `personal_send_context_snapshot` frame.
    pub frame: Value,
}

/// Opaque text-independent half of a turn. Holds decrypted context in
/// zeroizing fields; dropping it discards the turn and emits nothing.
pub struct VoiceTurnPrepared(PreparedVoiceTurn);

impl VoiceTurnPrepared {
    /// Use the bound context frames for an active Project after the server offers
    /// it on the live call. Scope and Focus authority are still checked normally.
    pub fn defer_active_project_context(&mut self) {
        self.0.defer_project_context = true;
    }
}

/// A pending admission frame and encrypted local user row. Nothing was sent.
pub struct VoiceTurnCommit {
    /// Payload of the `chat_turn_admit` frame the page sends.
    pub admit: Value,
    /// Encrypted user message object for the local row write.
    pub user_message: Value,
    /// Whether the turn asks for an AI reply.
    pub wait_ai: bool,
    /// Optional opaque job for Project context, tied to this admission.
    pub project_context: Option<VoiceTurnProjectContext>,
}

/// Private Project preparation for a committed voice turn. The canonical
/// privacy-prepared text stays in zeroizing Worker memory until this job ends.
pub struct VoiceTurnProjectContext {
    pub(super) identity: Value,
    pub(super) scope: AsyncCryptoScope,
    pub(super) final_text: Plain<String>,
    pub(super) personal_catalog: Plain<Vec<Value>>,
    pub(super) personal_catalog_chars: usize,
}

impl VoiceTurnProjectContext {
    /// Empty routing frame for an already active Project. The server verifies
    /// the binding and discovers current Focus from its authoritative scope.
    pub fn routing_frame(&self) -> Value {
        let mut frame = self.identity.clone();
        frame["phase"] = json!("routing");
        frame["context"] = json!({});
        frame
    }

    /// Failure receipt for the exact pending context on the same connection.
    pub fn failure_frame(&self) -> Value {
        let mut frame = self.identity.clone();
        frame["reason"] = json!("context_preparation_failed");
        frame
    }
}

impl Client {
    /// Build the snapshot frame for `turn_id` (also the user message id).
    pub fn voice_turn_begin(&self, chat_id: &str, turn_id: &str) -> VoiceTurnFrame {
        let (request_id, frame) = self.voice_turn_snapshot_frame(chat_id, turn_id);
        VoiceTurnFrame { request_id, frame }
    }

    /// Validate the snapshot result and run the text-independent stage.
    ///
    /// # Errors
    /// See `prepare_voice_turn`: Team chat, mismatched or unsuccessful result.
    pub async fn voice_turn_prepare(
        &self,
        chat_id: &str,
        turn_id: &str,
        request_id: &str,
        snapshot_result: Value,
    ) -> Result<VoiceTurnPrepared> {
        self.prepare_voice_turn(chat_id, turn_id, request_id, snapshot_result)
            .await
            .map(VoiceTurnPrepared)
    }

    /// Run the text-dependent stage for the final transcript. `created_at`
    /// (seconds) is the time of the page's optimistic row; the admitted row
    /// keeps it, `None` stamps the commit time.
    ///
    /// # Errors
    /// `Error::Invalid` for an empty transcript or call id; see
    /// `commit_voice_turn_from_state` for the rest.
    pub async fn voice_turn_commit(
        &mut self,
        prepared: VoiceTurnPrepared,
        turn_id: &str,
        call_id: &str,
        heard_boundary: Option<VoiceHeardBoundary>,
        final_text: &str,
        created_at: Option<u64>,
    ) -> Result<VoiceTurnCommit> {
        if final_text.trim().is_empty() || call_id.is_empty() {
            return Err(Error::Invalid(
                "A voice turn needs a transcript and a call id.",
            ));
        }
        let options = SendOptions {
            voice_call: Some(VoiceCallTurn {
                call_id: call_id.into(),
                turn_id: turn_id.into(),
                heard_boundary,
            }),
            ..SendOptions::default()
        };
        let done = self
            .commit_voice_turn_from_state(prepared.0, final_text, created_at, &options)
            .await?;
        Ok(VoiceTurnCommit {
            admit: done.admit.into_inner(),
            user_message: done.user_message.into_inner(),
            wait_ai: done.wait_ai,
            project_context: done.project_context,
        })
    }

    /// Collect the same Project details as an ordinary turn without holding up
    /// admission. Wire data is bound to the exact turn and socket context by
    /// the server. An account change or unavailable scope ends the job.
    ///
    /// # Errors
    /// See `active_project_context` for ownership, source and read refusals.
    pub async fn voice_turn_project_details(
        &mut self,
        job: VoiceTurnProjectContext,
    ) -> Result<Value> {
        let chat = super::required(&job.identity, "chat_id")?;
        job.scope.check_chat(self, chat)?;
        let mut context = Plain::new(self.active_project_context(chat, &job.final_text).await?);
        job.scope.check_chat(self, chat)?;
        let rows = context.as_object_mut().ok_or(Error::Protocol)?;
        rows.remove("active_focus_id");
        if let Some(Value::Array(project)) = rows.remove("project_memory_catalog") {
            let merged = super::memory_catalog::merge_project_catalog(
                job.personal_catalog.into_inner(),
                job.personal_catalog_chars,
                project,
            );
            rows.insert("memory_catalog".into(), Value::Array(merged));
        }
        let mut frame = job.identity;
        frame["phase"] = json!("details");
        frame["context"] = context.into_inner();
        Ok(frame)
    }
}
