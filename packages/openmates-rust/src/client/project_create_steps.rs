//! Step API of assistant-initiated Project creation for shells that own their
//! WebSocket (the web Worker binding). Shared client core: it runs the same
//! `project_create_report` as the native send loop, keeps the per-chat state
//! bounded and returns the `project_create_result` payload instead of sending
//! it. Spec: `feature.projects` `projects.creation.assistant-inferred`.
use super::*;

/// Chats whose creation state a long-lived Client keeps for its shell.
const MAX_CREATE_CHATS: usize = 16;

/// Per-chat [`ProjectCreateState`] of a long-lived Client, least recently
/// used first. An evicted state is wiped: its records hold decrypted names.
#[derive(Debug, Default)]
pub(in crate::client) struct CreateChats {
    states: BTreeMap<String, ProjectCreateState>,
    order: Vec<String>,
}

impl CreateChats {
    fn take(&mut self, chat: &str) -> ProjectCreateState {
        self.order.retain(|c| c != chat);
        self.states.remove(chat).unwrap_or_default()
    }

    fn put(&mut self, chat: &str, state: ProjectCreateState) {
        while self.order.len() >= MAX_CREATE_CHATS {
            let oldest = self.order.remove(0);
            if let Some(mut evicted) = self.states.remove(&oldest) {
                evicted.wipe();
            }
        }
        self.order.push(chat.to_owned());
        self.states.insert(chat.to_owned(), state);
    }
}

impl Client {
    /// Handle one `project_create_requested`, `project_create_confirmed` or
    /// `project_create_error` frame and return the `project_create_result`
    /// payload the shell must send, if any.
    ///
    /// A cloud request creates the encrypted Project and its default focus
    /// (`created`) or reports `failed` with a code; a duplicate request id
    /// returns `None` (one report per request id). For a location picker,
    /// the first step returns display choices and the selected destination
    /// is applied by a separate local `project_create_location_selected` step.
    ///
    /// # Errors
    /// `Invalid` for a frame without a chat id, `Cancelled`, and `Protocol`
    /// after more than eight distinct requests in one chat.
    pub async fn project_create_step(
        &mut self,
        kind: &str,
        event: &Value,
    ) -> Result<Option<Value>> {
        let chat = event["chat_id"]
            .as_str()
            .filter(|chat| !chat.is_empty())
            .ok_or(Error::Invalid("project create frame without chat id"))?
            .to_owned();
        let mut state = self.create_chats.take(&chat);
        let report = self
            .browser_create_step(kind, event, &chat, &mut state)
            .await;
        self.create_chats.put(&chat, state);
        report
    }

    async fn browser_create_step(
        &mut self,
        kind: &str,
        event: &Value,
        chat: &str,
        state: &mut ProjectCreateState,
    ) -> Result<Option<Value>> {
        let now = now_ms() / 1000;
        state.machine_decision = Some(MachineProjectDecision::Unavailable);
        let id = text(event, "request_id");
        if kind == "project_create_requested" {
            let picker = &event["pending_client_action"]["location_picker"];
            if let (Ok(request), Some(machines)) = (
                ProjectCreateRequest::parse(event, chat, now),
                picker["machines"].as_array(),
            ) {
                if state.entries.contains_key(id) || state.location_prompt.is_some() {
                    return Ok(None);
                }
                let master = self.master_capability()?;
                let mut options = Vec::new();
                for machine in machines.iter().take(5) {
                    let hash = text(machine, "host_device_hash");
                    if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                        continue;
                    }
                    let label = match master.decrypt_text(text(machine, "encrypted_name")).await {
                        Ok(label) => label,
                        Err(Error::Crypto) => continue,
                        Err(error) => return Err(error),
                    };
                    if !label.trim().is_empty() && label.chars().count() <= 80 {
                        options.push(json!({"id": hash, "label": label}));
                    }
                }
                if !options.is_empty() {
                    state.location_prompt = Some(event.clone());
                    return Ok(Some(json!({
                        "status": "choose_location", "chat_id": chat, "request_id": id,
                        "name": request.name, "machines": options,
                        "countdown_seconds": picker["countdown_seconds"].as_u64().unwrap_or(4).clamp(1, 10),
                    })));
                }
            }
        }
        if kind == "project_create_location_selected" {
            let Some(mut pending) = state.location_prompt.take() else {
                return Ok(None);
            };
            if pending["request_id"] != id {
                state.location_prompt = Some(pending);
                return Ok(None);
            }
            let action = &mut pending["pending_client_action"];
            let selected = text(event, "destination");
            if selected != "cloud" {
                let offered = action["location_picker"]["machines"]
                    .as_array()
                    .is_some_and(|options| {
                        options
                            .iter()
                            .any(|option| option["host_device_hash"] == selected)
                    });
                if !offered {
                    state.location_prompt = Some(pending);
                    return Err(Error::Invalid(
                        "This machine was not offered as a destination.",
                    ));
                }
                action["location"] = json!("machine");
                action["confirmation_required"] = json!(true);
                action["focus"]["activate"] = json!("after_confirmation");
                let team_id = action["team_id"].as_str().map(str::to_owned);
                let filters = crate::work::ProjectFilters {
                    personal: team_id.is_none(),
                    team_id,
                    include_archived: None,
                };
                state.machine_decision = Some(
                    match self
                        .projects()
                        .with_filters(filters)
                        .creation_machine_online(selected)
                        .await
                    {
                        Ok(true) => MachineProjectDecision::Confirm {
                            host_device_hash: Some(selected.to_owned()),
                        },
                        Ok(false) => MachineProjectDecision::Offline,
                        Err(Error::Cancelled) => return Err(Error::Cancelled),
                        Err(_) => MachineProjectDecision::Unavailable,
                    },
                );
            }
            return self
                .project_create_report("project_create_requested", &pending, chat, now, state)
                .await;
        }
        if kind == "project_create_error"
            && state
                .location_prompt
                .as_ref()
                .is_some_and(|pending| pending["request_id"] == id)
        {
            state.location_prompt = None;
        }
        self.project_create_report(kind, event, chat, now, state)
            .await
    }
}

#[cfg(test)]
#[path = "project_create_steps_tests.rs"]
mod tests;
