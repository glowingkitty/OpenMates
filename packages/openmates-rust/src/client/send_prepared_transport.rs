//! Prepares the identity, encrypted chat material and version of a saved turn.
//! The WebSocket wrapper adds its connection and release fence after preparation.
//! Shared client core, see specifications/features/chats/specification.yml.
use super::*;

/// Turn inputs owned by the core before a dispatch transport is opened.
pub(in crate::client) struct PreparedTurnMaterial {
    pub(in crate::client) generation: u64,
    pub(in crate::client) id: String,
    pub(in crate::client) turn: String,
    pub(in crate::client) message: String,
    pub(in crate::client) chat: Plain<Chat>,
    pub(in crate::client) new_chat: bool,
    pub(in crate::client) key: Key,
    pub(in crate::client) wrapped: String,
    pub(in crate::client) baseline: u64,
    pub(in crate::client) existing: Plain<Vec<Value>>,
    pub(in crate::client) team_preparation: Plain<Option<Value>>,
}

/// Prepared material paired with the WebSocket and its post-refresh release scope.
pub(in crate::client) struct PreparedTurnTransport {
    pub(in crate::client) material: PreparedTurnMaterial,
    pub(in crate::client) ws: Socket,
    pub(in crate::client) release_scope: AsyncCryptoScope,
}

impl Client {
    /// Resolve existing chat material and reserve a turn identity before dispatch.
    pub(in crate::client) async fn prepare_saved_turn_material(
        &mut self,
        chat_id: Option<&str>,
        options: &SendOptions,
        cancel: &CancellationToken,
    ) -> Result<PreparedTurnMaterial> {
        self.verify_private_operation()?;
        let generation = self.generation;
        let wrapping = self.wrapping_capability().await?;
        Self::require_turn_slug_index(&wrapping, options.slug.is_some())?;
        // Caller-reserved ids (a new chat's id, the user message id) or fresh ones.
        let (id, message) = self.turn_identity(chat_id, options.reserved_ids.as_ref())?;
        let turn = uuid::Uuid::new_v4().to_string();
        if let Some(observation) = &self.scoped_send_observation {
            let mut observation = observation.lock().map_err(|_| Error::Cancelled)?;
            observation.identity = Some(SavedSendRecoveryIdentity {
                chat: id.clone(),
                turn: turn.clone(),
                message: message.clone(),
            });
        }
        let chat = Plain::new(if let Some(id) = chat_id {
            self.open_chat_live(id).await?
        } else {
            Chat {
                id: id.clone(),
                ..Chat::default()
            }
        });
        let details = self.chats.get(&id).cloned();
        let new_chat = details.as_ref().is_none_or(super::sync::draft_only);
        let (key, wrapped) = self
            .turn_chat_material_with_capability(details.as_ref(), &wrapping)
            .await?;
        let baseline = details
            .as_ref()
            .and_then(|d| d["messages_v"].as_u64())
            .unwrap_or(0);

        let mut existing = Plain::new(vec![]);
        for row in self.history.get(&id).into_iter().flatten() {
            let mappings = Plain::new(decrypt_optional(row, "encrypted_pii_mappings", &key)?);
            if !mappings.is_empty() {
                let mappings: Vec<Value> = serde_json::from_str(&mappings)?;
                existing.extend(mappings)
            }
        }
        let team_preparation = Plain::new(if self.team()?.is_some() {
            Some(self.team_send_preparation(&id).await?)
        } else {
            None
        });
        if cancel.is_cancelled() {
            return Err(Error::Cancelled);
        }
        Ok(PreparedTurnMaterial {
            generation,
            id,
            turn,
            message,
            chat,
            new_chat,
            key,
            wrapped,
            baseline,
            existing,
            team_preparation,
        })
    }

    /// Prepare a saved turn and open the WebSocket required by the streaming driver.
    ///
    /// # Errors
    /// Propagates operation-scope, history, crypto and connection errors.
    pub(in crate::client) async fn prepare_saved_turn_transport(
        &mut self,
        chat_id: Option<&str>,
        options: &SendOptions,
        cancel: &CancellationToken,
    ) -> Result<PreparedTurnTransport> {
        let material = self
            .prepare_saved_turn_material(chat_id, options, cancel)
            .await?;
        // Session refresh can rotate a credential. Let it finish and preserve
        // the new token before honoring cancellation of the socket operation.
        // The capability is per socket: only a shell that renders the created
        // Project card opts in, so other clients keep today's behaviour.
        self.extra_socket_capabilities = Vec::new();
        if options.project_create_requests {
            self.extra_socket_capabilities
                .push(PROJECT_CREATE_CAPABILITY);
        }
        if options.project_file_jobs && PROJECT_FILE_JOBS_AVAILABLE {
            self.extra_socket_capabilities
                .push(PROJECT_FILE_JOBS_CAPABILITY);
            // A file-job client also runs the turn's commands on a machine source.
            self.extra_socket_capabilities
                .push(crate::client::remote_command_jobs::REMOTE_COMMAND_JOBS_CAPABILITY);
        }
        if options.memory_write_jobs {
            self.extra_socket_capabilities
                .push(MEMORY_WRITE_JOBS_CAPABILITY);
        }
        let socket = self.socket_with_task_jobs(options.task_update_jobs).await;
        self.extra_socket_capabilities.clear();
        let mut ws = socket?;
        if cancel.is_cancelled() {
            let _ = ws.close(None).await;
            return Err(Error::Cancelled);
        }
        let release_scope = AsyncCryptoScope::begin(self)?;
        release_scope.check_chat(self, &material.id)?;
        Ok(PreparedTurnTransport {
            material,
            ws,
            release_scope,
        })
    }
}
