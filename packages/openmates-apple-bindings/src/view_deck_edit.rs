//! Manual slides editor for the Apple app: a handle table over the core deck replica
//! (`DeckDocuments`: open, apply, undo, redo, view, markup, close) plus the content
//! builder for saving the edited deck as the next version. Every decision stays in the
//! core; JSON text crosses unchanged (wire shapes pinned by `deck_wire_fixture.json`).
//! spec: specifications/features/slides (live-collab.core.one-shared-model).

use crate::view_embeds::EmbedEditError;
use openmates_sdk::client::shared_items::deck_handles::{DeckDocuments, DeckHandleError};
use std::sync::{Mutex, mpsc};

/// A deck call failed; `code` is the core's stable code (`slides_invalid_operation`,
/// `shared_item_unknown_handle`, `slides_last_slide`, ...).
#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum DeckEditError {
    #[error("deck edit failed: {code}")]
    Failed { code: String },
}

impl From<DeckHandleError> for DeckEditError {
    fn from(error: DeckHandleError) -> Self {
        Self::Failed {
            code: error.code().to_owned(),
        }
    }
}

type Job = Box<dyn FnOnce(&mut DeckDocuments) + Send>;

/// The open decks of one editor screen. The replicas hold non-`Send` Yjs observers, so one
/// worker thread owns the table and every call runs there (calls are serialised).
#[derive(uniffi::Object)]
pub struct DeckEditSession {
    jobs: Mutex<mpsc::Sender<Job>>,
}

impl DeckEditSession {
    /// Runs `call` on the worker thread and waits for its answer.
    fn run<R: Send + 'static>(
        &self,
        call: impl FnOnce(&mut DeckDocuments) -> R + Send + 'static,
    ) -> Result<R, DeckEditError> {
        let (reply, answer) = mpsc::channel();
        let job: Job = Box::new(move |table| {
            // The caller may have gone away; the answer is then unused.
            let _ = reply.send(call(table));
        });
        let gone = || DeckEditError::Failed {
            code: "deck_session_closed".to_owned(),
        };
        self.jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .send(job)
            .map_err(|_| gone())?;
        answer.recv().map_err(|_| gone())
    }

    fn run_handle<R: Send + 'static>(
        &self,
        call: impl FnOnce(&mut DeckDocuments) -> Result<R, DeckHandleError> + Send + 'static,
    ) -> Result<R, DeckEditError> {
        Ok(self.run(call)??)
    }
}

#[uniffi::export]
impl DeckEditSession {
    /// An empty session.
    #[uniffi::constructor]
    pub fn new() -> Self {
        let (jobs, inbox) = mpsc::channel::<Job>();
        std::thread::spawn(move || {
            let mut table = DeckDocuments::new();
            // Ends when the session (the sender) is dropped.
            while let Ok(job) = inbox.recv() {
                job(&mut table);
            }
        });
        Self {
            jobs: Mutex::new(jobs),
        }
    }

    /// Opens normalised slides markup and answers the handle; read the first view with
    /// `view_json`.
    pub fn open(&self, markup: String) -> Result<u32, DeckEditError> {
        let opened = self.run_handle(move |table| table.open(&markup))?;
        serde_json::from_str::<serde_json::Value>(&opened)
            .ok()
            .and_then(|value| value["handle"].as_u64())
            .and_then(|handle| u32::try_from(handle).ok())
            .ok_or_else(|| DeckEditError::Failed {
                code: "slides_invalid_operation".to_owned(),
            })
    }

    /// Applies one `DeckOperation` JSON; answers `{"outcome","view"}` JSON.
    pub fn apply(&self, handle: u32, operation_json: String) -> Result<String, DeckEditError> {
        self.run_handle(move |table| table.apply(handle, &operation_json))
    }

    /// Reverts the latest operation; answers `{"changed","view"}` JSON.
    pub fn undo(&self, handle: u32) -> Result<String, DeckEditError> {
        self.run_handle(move |table| table.undo(handle))
    }

    /// Re-applies the latest undone operation; answers `{"changed","view"}` JSON.
    pub fn redo(&self, handle: u32) -> Result<String, DeckEditError> {
        self.run_handle(move |table| table.redo(handle))
    }

    /// The render view model; answers `{"view"}` JSON.
    pub fn view_json(&self, handle: u32) -> Result<String, DeckEditError> {
        self.run_handle(move |table| table.view(handle))
    }

    /// Normalised slides markup to save.
    pub fn markup(&self, handle: u32) -> Result<String, DeckEditError> {
        self.run_handle(move |table| table.to_markup(handle))
    }

    /// Closes the replica; false when the handle was not open.
    pub fn close(&self, handle: u32) -> bool {
        self.run(move |table| table.close(handle)).unwrap_or(false)
    }
}

impl Default for DeckEditSession {
    fn default() -> Self {
        Self::new()
    }
}

/// The TOON string to save when the edited deck `markup` becomes version
/// `version_number` of the deck embed whose content object is `current_content`.
///
/// # Errors
/// `Validation { invalid_head }` when the content is not an object, the markup is not a
/// normalised deck or `version_number` is below 1.
#[uniffi::export]
pub fn deck_embed_edit_content(
    current_content: String,
    markup: String,
    version_number: i64,
) -> Result<String, EmbedEditError> {
    let invalid = || EmbedEditError::Validation {
        code: "invalid_head".to_owned(),
    };
    let version = u64::try_from(version_number)
        .ok()
        .filter(|version| *version >= 1)
        .ok_or_else(invalid)?;
    openmates_sdk::work::deck_edit_content(&current_content, &markup, version)
        .map(|content| content.as_str().to_owned())
        .map_err(|_| invalid())
}

/// Core inline markup of the edited slides text box (its contenteditable innerHTML): browser
/// tags mapped to the inline subset, Enter lines as `<br/>`, text escaped. Same output as
/// web `editableToMarkup`.
#[uniffi::export]
pub fn deck_inline_markup_from_html(html: String) -> String {
    openmates_sdk::client::shared_items::deck_inline_html::deck_inline_markup_from_html(&html)
}
