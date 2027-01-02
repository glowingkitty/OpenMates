//! Every call is booked twice before it is sent: in the limits for pictures and titles, and in the
//! provider credit ledger as "credits only". The person's own credits are never touched.

use chrono::{Duration, SecondsFormat, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;
use zeroize::Zeroizing;

/// The provider's name in the credit ledger; the API's existing call goes to the same one.
const CREDIT_OF: &str = "anthropic";
/// How long a booking is held open for a call.
pub const RESERVED_FOR_MINUTES: i64 = 10;

/// The internal data service with one access per area.
#[derive(Clone)]
pub struct Money {
    pub http: reqwest::Client,
    pub address: String,
    pub limits_token: Zeroizing<String>,
    pub ledger_token: Zeroizing<String>,
}

/// The booking did not answer, so nothing may be sent.
#[derive(thiserror::Error, Debug, PartialEq)]
#[error("the booking is unavailable")]
pub struct BookingUnavailable;

/// The decision of the limits.
#[derive(Deserialize, Debug)]
pub struct Admission {
    pub admitted: bool,
    pub reason: Option<String>,
    pub attempt: Option<i16>,
    pub left: i64,
}

#[derive(Deserialize)]
struct Left {
    left: i64,
}

/// What is booked: one older chat or one new answer of one account.
#[derive(Clone)]
pub struct Entry {
    pub account_id: String,
    pub kind: &'static str,
    pub id: String,
    /// The chat of a new answer, which is then not paid again as an older chat.
    pub chat_of_answer: Option<String>,
}

/// How a booked attempt ended.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Outcome {
    Done,
    Failed,
    NotSent,
}

impl Outcome {
    fn name(self) -> &'static str {
        match self {
            Self::Done => "done",
            Self::Failed => "failed",
            Self::NotSent => "not_sent",
        }
    }
}

impl Money {
    async fn post(
        &self,
        path: &str,
        token: &Zeroizing<String>,
        body: &Value,
    ) -> Result<reqwest::Response, BookingUnavailable> {
        self.http
            .post(format!("{}{path}", self.address))
            .bearer_auth(token.as_str())
            .json(body)
            .send()
            .await
            .map_err(|_| BookingUnavailable)
    }

    /// Ask the limits for one attempt and book its highest possible cost.
    ///
    /// # Errors
    /// Fails when the limits gave no clear answer.
    pub async fn reserve(
        &self,
        entry: &Entry,
        retry: bool,
        upper_bound: u64,
    ) -> Result<Admission, BookingUnavailable> {
        self.decide(entry, retry, upper_bound, false).await
    }

    /// What the limits would say to an attempt; nothing is booked.
    ///
    /// # Errors
    /// Fails when the limits gave no clear answer.
    pub async fn look(
        &self,
        entry: &Entry,
        upper_bound: u64,
    ) -> Result<Admission, BookingUnavailable> {
        self.decide(entry, false, upper_bound, true).await
    }

    async fn decide(
        &self,
        entry: &Entry,
        retry: bool,
        upper_bound: u64,
        only_look: bool,
    ) -> Result<Admission, BookingUnavailable> {
        self.post(
            "/internal/v1/timeline-cards/reserve",
            &self.limits_token,
            &json!({
                "account_id": entry.account_id, "kind": entry.kind, "entry_id": entry.id, "retry": retry,
                "upper_bound_microusd": upper_bound, "chat_id": entry.chat_of_answer,
                "only_look": only_look,
            }),
        )
        .await?
        .error_for_status()
        .map_err(|_| BookingUnavailable)?
        .json()
        .await
        .map_err(|_| BookingUnavailable)
    }

    /// Replace the booked amount by the real one; `None` keeps the booked amount as the cost.
    ///
    /// # Errors
    /// Fails when the booking stays as it was; the limits then still hold.
    pub async fn settle(
        &self,
        entry: &Entry,
        attempt: i16,
        outcome: Outcome,
        cost: Option<u64>,
    ) -> Result<i64, BookingUnavailable> {
        let settled: Left = self
            .post(
                "/internal/v1/timeline-cards/settle",
                &self.limits_token,
                &json!({
                    "account_id": entry.account_id, "kind": entry.kind, "entry_id": entry.id, "attempt": attempt,
                    "outcome": outcome.name(), "actual_microusd": cost,
                }),
            )
            .await?
            .error_for_status()
            .map_err(|_| BookingUnavailable)?
            .json()
            .await
            .map_err(|_| BookingUnavailable)?;
        Ok(settled.left)
    }

    /// Book provider credit. `None` when there is no free credit for this call.
    ///
    /// # Errors
    /// Fails when the ledger gave no clear answer; that is not the same as "no credit".
    pub async fn reserve_credit(
        &self,
        upper_bound: u64,
    ) -> Result<Option<Uuid>, BookingUnavailable> {
        let id = Uuid::new_v4();
        let finish_by = (Utc::now() + Duration::minutes(RESERVED_FOR_MINUTES))
            .to_rfc3339_opts(SecondsFormat::Millis, true);
        let response = self
            .post(
                "/internal/v1/timeline-credit/reserve",
                &self.ledger_token,
                &json!({
                    "protocol_version": 1, "attempt_id": id, "key_id": CREDIT_OF,
                    "upper_bound_microusd": upper_bound, "finish_by": finish_by,
                    "credit_only": true,
                }),
            )
            .await?;
        // A key without a credit pool is unknown to the ledger: also no free credit.
        if response.status().as_u16() == 404 {
            return Ok(None);
        }
        let answer: Value = response
            .error_for_status()
            .map_err(|_| BookingUnavailable)?
            .json()
            .await
            .map_err(|_| BookingUnavailable)?;
        Ok((answer["data"]["admitted"] == true).then_some(id))
    }

    /// Report the real cost to the ledger.
    ///
    /// # Errors
    /// Fails when the booked amount stays as the cost.
    pub async fn settle_credit(&self, id: Uuid, cost: u64) -> Result<(), BookingUnavailable> {
        self.post(
            "/internal/v1/timeline-credit/settle",
            &self.ledger_token,
            &json!({"protocol_version": 1, "attempt_id": id, "actual_microusd": cost}),
        )
        .await?
        .error_for_status()
        .map(|_| ())
        .map_err(|_| BookingUnavailable)
    }
}
