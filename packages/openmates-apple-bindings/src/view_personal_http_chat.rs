//! Apple binding for the shared Personal HTTPS turn and completion lifecycle.
//! The shell stores checkpoint bytes. Rust validates and commits the exact row.
//! Contract: specifications/features/chats/specification.yml.
use crate::{CoreError, core::CoreCancellation, view_core::ViewModelCore};
use openmates_sdk::{
    client::{
        CompletionRecoveryAdmission, CompletionRecoveryCheckpoint,
        CompletionRecoveryDurableReceipt, CompletionRecoveryStage, PersonalHttpTurnAdmission,
    },
    error::Error,
    view_model::ViewHost,
};
use std::sync::{Arc, Mutex};
use zeroize::Zeroizing;

/// Stable server identities to retain until a Personal turn settles.
#[derive(uniffi::Record)]
pub struct ApplePersonalTurnReceipt {
    /// Canonical chat identity.
    pub chat_id: String,
    /// Original durable turn.
    pub turn_id: String,
    /// Admitted user message.
    pub user_message_id: String,
    /// Server admission state, processing or finished.
    pub state: String,
    /// Exact worker-created recovery job when still processing.
    pub recovery_job_id: Option<String>,
    /// Reserved or already committed assistant identity.
    pub assistant_message_id: Option<String>,
}

impl From<PersonalHttpTurnAdmission> for ApplePersonalTurnReceipt {
    fn from(receipt: PersonalHttpTurnAdmission) -> Self {
        Self {
            chat_id: receipt.chat_id,
            turn_id: receipt.turn_id,
            user_message_id: receipt.user_message_id,
            state: receipt.state,
            recovery_job_id: receipt.recovery_job_id,
            assistant_message_id: receipt.assistant_message_id,
        }
    }
}

impl From<ApplePersonalTurnReceipt> for PersonalHttpTurnAdmission {
    fn from(receipt: ApplePersonalTurnReceipt) -> Self {
        Self {
            chat_id: receipt.chat_id,
            turn_id: receipt.turn_id,
            user_message_id: receipt.user_message_id,
            state: receipt.state,
            recovery_job_id: receipt.recovery_job_id,
            assistant_message_id: receipt.assistant_message_id,
        }
    }
}

/// An in-process, one-use scoped completion stage. A persisted checkpoint can
/// be staged again after the original stage is lost.
#[derive(uniffi::Object)]
pub struct ApplePersonalCompletionStage {
    stage: Mutex<Option<CompletionRecoveryStage>>,
}

/// Outcome of checking an admitted turn for encrypted completion.
#[derive(uniffi::Enum)]
pub enum ApplePersonalCompletion {
    /// The job is still pending or currently leased elsewhere.
    Deferred,
    /// The canonical assistant reply is durable.
    Canonical,
    /// Persist the opaque bytes and read them back before committing the stage.
    Ready {
        /// Same-process stage carrying the original session and lease.
        stage: Arc<ApplePersonalCompletionStage>,
        /// Opaque checkpoint with the encrypted candidate.
        checkpoint: Vec<u8>,
    },
}

#[uniffi::export]
impl ViewModelCore {
    /// Admit ordinary Personal text over HTTPS after durably storing the
    /// encrypted attempt. Retrying an editor revision retains the original IDs.
    pub async fn admit_personal_text_https(
        &self,
        chat_id: String,
        new_chat: bool,
        editor_revision: u64,
        text: String,
        cancellation: Option<Arc<CoreCancellation>>,
    ) -> std::result::Result<ApplePersonalTurnReceipt, CoreError> {
        let text = Zeroizing::new(text);
        let (shared, cancel) = (self.shared.clone(), self.detached(cancellation));
        let storage = shared.engine.clone();
        self.run(async move {
            let result = shared
                .signed_in(cancel, move |host, _, cancel| {
                    Box::pin(async move {
                        let core = host.core_mut();
                        let receipt = core
                            .client_mut()
                            .admit_durable_personal_text_https(
                                storage.bytes(),
                                &chat_id,
                                new_chat,
                                editor_revision,
                                &text,
                                cancel,
                            )
                            .await?;
                        core.persist().await?;
                        Ok(receipt.into())
                    })
                })
                .await?;
            Ok(result)
        })
        .await
    }

    /// Check the exact admitted job. A durable checkpoint from a previous
    /// attempt can resume the same ciphertext without starting inference.
    pub async fn stage_personal_completion_https(
        &self,
        receipt: ApplePersonalTurnReceipt,
        checkpoint: Option<Vec<u8>>,
        cancellation: Option<Arc<CoreCancellation>>,
    ) -> std::result::Result<ApplePersonalCompletion, CoreError> {
        let (shared, cancel) = (self.shared.clone(), self.detached(cancellation));
        let storage = shared.engine.clone();
        self.run(async move {
            let result = shared
                .signed_in(cancel, move |host, _, cancel| {
                    Box::pin(async move {
                        let checkpoint = checkpoint
                            .as_deref()
                            .map(serde_json::from_slice)
                            .transpose()?;
                        let core = host.core_mut();
                        let client = core.client_mut();
                        let receipt = PersonalHttpTurnAdmission::from(receipt);
                        client.set_foreground_completion_recovery(true)?;
                        let admission = client
                            .stage_personal_completion_https(&receipt, checkpoint, cancel)
                            .await?;
                        if matches!(admission, CompletionRecoveryAdmission::Canonical(_)) {
                            client.mark_durable_personal_text_https_settled(
                                storage.bytes(),
                                &receipt.chat_id,
                                &receipt.turn_id,
                            )?;
                        }
                        core.persist().await?;
                        Ok(match admission {
                            CompletionRecoveryAdmission::Deferred => {
                                ApplePersonalCompletion::Deferred
                            }
                            CompletionRecoveryAdmission::Canonical(_) => {
                                ApplePersonalCompletion::Canonical
                            }
                            CompletionRecoveryAdmission::Ready(stage) => {
                                let checkpoint = serde_json::to_vec(&stage.checkpoint()?)?;
                                ApplePersonalCompletion::Ready {
                                    stage: Arc::new(ApplePersonalCompletionStage {
                                        stage: Mutex::new(Some(*stage)),
                                    }),
                                    checkpoint,
                                }
                            }
                        })
                    })
                })
                .await?;
            Ok(result)
        })
        .await
    }

    /// Commit the stage only when the exact opaque checkpoint read back from
    /// durable storage matches. A failure leaves the checkpoint resumable.
    pub async fn commit_personal_completion_https(
        &self,
        stage: Arc<ApplePersonalCompletionStage>,
        readback: Vec<u8>,
        cancellation: Option<Arc<CoreCancellation>>,
    ) -> std::result::Result<(), CoreError> {
        let (shared, cancel) = (self.shared.clone(), self.detached(cancellation));
        let storage = shared.engine.clone();
        self.run(async move {
            shared
                .signed_in(cancel, move |host, _, cancel| {
                    Box::pin(async move {
                        let checkpoint: CompletionRecoveryCheckpoint =
                            serde_json::from_slice(&readback)?;
                        let durable = CompletionRecoveryDurableReceipt {
                            checkpoint_sha256: checkpoint.digest()?,
                        };
                        let stage = stage
                            .stage
                            .lock()
                            .map_err(|_| Error::Cancelled)?
                            .take()
                            .ok_or(Error::Conflict)?;
                        let core = host.core_mut();
                        core.client_mut()
                            .commit_completion_recovery(stage, durable, cancel)
                            .await?;
                        core.client().mark_durable_personal_text_https_settled(
                            storage.bytes(),
                            &checkpoint.job().chat_id,
                            checkpoint.job().turn_id.as_deref().ok_or(Error::Protocol)?,
                        )?;
                        core.persist().await
                    })
                })
                .await?;
            Ok(())
        })
        .await
    }
}
