//! HTTPS IO for the existing Personal completion stage and commit algorithm.
use super::phase_runtime::{MainPersistAttempt, RecoveryPhases};
use super::*;

pub(super) enum RecoveryTransport {
    Socket(Socket),
    PersonalHttp,
}

#[derive(Clone, Copy)]
pub(super) enum PersonalRecoveryOperation {
    Claim,
    Persist,
}

pub(super) fn processing_job(
    admission: &super::super::PersonalHttpTurnAdmission,
) -> Result<CompletionRecoveryJob> {
    if admission.state != "processing" {
        return Err(Error::Invalid("This turn is no longer processing."));
    }
    let job = CompletionRecoveryJob {
        kind: CompletionRecoveryKind::Main,
        job_id: admission.recovery_job_id.clone().ok_or(Error::Protocol)?,
        chat_id: admission.chat_id.clone(),
        turn_id: Some(admission.turn_id.clone()),
        assistant_message_id: admission.assistant_message_id.clone(),
        task_id: None,
        stage: None,
        chat_key_version: 1,
        created_at: None,
    };
    validate_job(&job)?;
    Ok(job)
}

impl PersonalRecoveryOperation {
    fn path(self, job: &CompletionRecoveryJob) -> Result<String> {
        validate_job(job)?;
        if job.kind != CompletionRecoveryKind::Main {
            return Err(Error::Forbidden);
        }
        let turn = job.turn_id.as_deref().ok_or(Error::Protocol)?;
        let operation = match self {
            Self::Claim => "claim",
            Self::Persist => "persist",
        };
        Ok(format!(
            "/v1/chats/{}/turns/{turn}/recovery/{}/{operation}",
            job.chat_id, job.job_id
        ))
    }
}

impl RecoveryTransport {
    pub(super) fn into_socket(self) -> Option<Socket> {
        match self {
            Self::Socket(socket) => Some(socket),
            Self::PersonalHttp => None,
        }
    }

    pub(super) async fn claim<P: RecoveryPhases>(
        &mut self,
        phases: &mut P,
        job: &CompletionRecoveryJob,
        fence: &RecoveryFence,
    ) -> Result<Value> {
        match self {
            Self::Socket(socket) => {
                let (request, reply) = match job.kind {
                    CompletionRecoveryKind::Main => ("recovery_job_claim", "recovery_job_claimed"),
                    CompletionRecoveryKind::Metadata => {
                        ("metadata_job_claim", "metadata_job_claimed")
                    }
                };
                phases
                    .exchange(socket, request, json!({}), reply, &job.job_id, fence)
                    .await
            }
            Self::PersonalHttp => {
                match phases
                    .personal_http(PersonalRecoveryOperation::Claim, job, None, fence)
                    .await?
                {
                    MainPersistAttempt::Persisted(value) => Ok(value),
                    MainPersistAttempt::VersionConflict => Err(Error::Protocol),
                }
            }
        }
    }

    pub(super) async fn persist_main<P: RecoveryPhases>(
        &mut self,
        phases: &mut P,
        job: &CompletionRecoveryJob,
        payload: Value,
        fence: &RecoveryFence,
    ) -> Result<MainPersistAttempt> {
        match self {
            Self::Socket(socket) => {
                phases
                    .persist_main(socket, payload, &job.job_id, fence)
                    .await
            }
            Self::PersonalHttp => {
                phases
                    .personal_http(
                        PersonalRecoveryOperation::Persist,
                        job,
                        Some(payload),
                        fence,
                    )
                    .await
            }
        }
    }

    pub(super) fn require_socket(&mut self) -> Result<&mut Socket> {
        match self {
            Self::Socket(socket) => Ok(socket),
            Self::PersonalHttp => Err(Error::Forbidden),
        }
    }
}

impl Client {
    pub(super) async fn personal_recovery_request(
        &mut self,
        operation: PersonalRecoveryOperation,
        job: &CompletionRecoveryJob,
        body: Option<Value>,
        fence: &RecoveryFence,
    ) -> Result<MainPersistAttempt> {
        let path = operation.path(job)?;
        self.require_session()?;
        if self.team()?.is_some() {
            return Err(Error::Forbidden);
        }
        let scope = AsyncCryptoScope::begin(self)?;
        scope.check_chat(self, &job.chat_id)?;
        fence.check_client(self)?;
        let mut status = None;
        let result = fence
            .run(self.request_task_headers_observed(
                Method::POST,
                &path,
                body,
                None,
                None,
                None,
                &mut status,
            ))
            .await;
        scope.check_chat(self, &job.chat_id)?;
        fence.check_client(self)?;
        match (operation, status, result) {
            (PersonalRecoveryOperation::Claim, Some(404), Err(Error::Invalid(_))) => {
                Err(Error::Conflict)
            }
            (PersonalRecoveryOperation::Persist, Some(412), Err(Error::Protocol)) => {
                Ok(MainPersistAttempt::VersionConflict)
            }
            (PersonalRecoveryOperation::Persist, _, Ok(value)) if value["job_id"] != job.job_id => {
                Err(Error::Protocol)
            }
            (_, _, result) => result.map(MainPersistAttempt::Persisted),
        }
    }
}
