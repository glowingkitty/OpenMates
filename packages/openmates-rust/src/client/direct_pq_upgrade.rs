//! Background migration of the caller's Direct-chat envelopes to v2 (plan
//! post-quantum-hybrid D-3, spec teams.direct-chat.post-quantum-envelopes):
//! for each cached Direct chat of the active Team it adds the caller's OMDM2
//! copy of the same chat key, re-opens the server projection, checks it equals
//! the v1 key in constant time and only then confirms, which lets the server
//! retire v1 once no legacy reader remains. Idempotent and resumable: every
//! step is derived from the server projection, a failure leaves v1 untouched.
use super::*;

/// Outcome of one bounded upgrade pass, for logs and tests.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct PqUpgradeReport {
    /// v2 copies added in this pass.
    pub sealed: usize,
    /// Chats whose v2 copy was verified equal to v1 and confirmed.
    pub confirmed: usize,
    /// Chats where the server retired the v1 copy after confirmation.
    pub retired: usize,
}

/// Next step for one chat, read from the caller's projection.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Step {
    /// No v2 copy yet: seal one from the v1 key.
    Seal,
    /// Both copies present: verify equality and confirm.
    Confirm,
    /// Already v2-only or nothing to do.
    Done,
}

pub(super) fn step(row: &Value) -> Step {
    let legacy = row["encrypted_chat_key"].as_str();
    let has_v1 = legacy.is_some_and(|key| key.starts_with("OMDM1."));
    match (has_v1, row["encrypted_chat_key_v2"].as_str().is_some()) {
        (true, false) => Step::Seal,
        (true, true) => Step::Confirm,
        _ => Step::Done,
    }
}

/// Constant-time equality of two chat keys (no early exit on the first byte).
pub(super) fn same_key(a: &[u8; 32], b: &[u8; 32]) -> bool {
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// The v1-only view of a projection: opens the OMDM1 copy even when v2 exists.
pub(super) fn v1_view(row: &Value) -> Value {
    let mut view = row.clone();
    if let Some(map) = view.as_object_mut() {
        map.remove("encrypted_chat_key_v2");
    }
    view
}

impl Client {
    /// Upgrade at most `budget` of the caller's cached Direct chats in the
    /// active Team by one step each. Does nothing before pq enrolment.
    ///
    /// # Errors
    /// `Crypto` when a v2 copy does not open to the v1 key (that chat is not
    /// confirmed, so its v1 copy stays); transport errors as usual. Callers
    /// report and retry on the next pass; nothing is shown to the user.
    pub(crate) async fn upgrade_direct_envelopes(
        &mut self,
        budget: usize,
    ) -> Result<PqUpgradeReport> {
        let mut report = PqUpgradeReport::default();
        let Some(team) = self.team()?.map(str::to_owned) else {
            return Ok(report);
        };
        let generation = self.generation;
        // No Direct identity yet means no Direct chats to upgrade.
        if !self
            .chats
            .values()
            .any(|row| row["chat_visibility"] == "direct")
        {
            return Ok(report);
        }
        self.load_direct_identity().await?;
        let Some((own_hash, pq_key_id, public)) = self.own_pq_recipient()? else {
            return Ok(report);
        };
        let rows: Vec<Value> = self
            .chats
            .values()
            .filter(|row| row["chat_visibility"] == "direct" && step(row) != Step::Done)
            .take(budget)
            .cloned()
            .collect();
        for row in rows {
            if self.generation != generation || self.team()? != Some(team.as_str()) {
                return Err(Error::Cancelled);
            }
            let chat = required(&row, "id")?.to_owned();
            let v1_key = self.direct_chat_key(&v1_view(&row))?;
            let mut current = row;
            if step(&current) == Step::Seal {
                let envelope =
                    pq::seal_direct(&v1_key, &team, &chat, &own_hash, &pq_key_id, &public)?;
                let response = self
                    .request(
                        Method::PUT,
                        &format!(
                            "/v1/direct-chats/{}/key-envelopes/{}/v2",
                            segment(&chat),
                            segment(&own_hash)
                        ),
                        Some(json!({"pq_key_id":pq_key_id,"encrypted_chat_key_v2":envelope})),
                    )
                    .await?;
                current = response
                    .get("chat")
                    .filter(|c| c.is_object())
                    .ok_or(Error::Protocol)?
                    .clone();
                report.sealed += 1;
            }
            // Verify the stored v2 copy (as the server projects it) opens to
            // exactly the v1 key before anything can be retired.
            let v2_key = self.direct_chat_key(&current)?;
            if !same_key(&v1_key, &v2_key) {
                return Err(Error::Crypto);
            }
            let confirmed = self
                .request(
                    Method::POST,
                    &format!(
                        "/v1/direct-chats/{}/key-envelopes/confirm-v2",
                        segment(&chat)
                    ),
                    Some(json!({"pq_key_id":pq_key_id})),
                )
                .await?;
            report.confirmed += 1;
            if confirmed["v1_retired"] == true {
                report.retired += 1;
            }
            if let Some(chat_row) = confirmed.get("chat").filter(|c| c.is_object()) {
                self.insert_chat_row(chat.clone(), chat_row.clone());
            }
        }
        Ok(report)
    }

    /// Own hash, X-Wing key ID and public key, `None` before pq enrolment.
    fn own_pq_recipient(&self) -> Result<Option<(String, String, Vec<u8>)>> {
        let session = self.require_session()?;
        let identity = self
            .direct_identity
            .as_ref()
            .filter(|identity| identity.scope == account_scope(session))
            .ok_or(Error::Forbidden)?;
        Ok(identity.pq.as_ref().map(|pq| {
            (
                sha256(&identity.owner),
                pq.key_id.clone(),
                crate::crypto::xwing::public_key(&pq.seed).to_vec(),
            )
        }))
    }
}

#[cfg(test)]
#[path = "direct_pq_upgrade_tests.rs"]
mod tests;
