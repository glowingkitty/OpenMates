//! A picture and a short title for one older chat or one new answer, in two steps.
//!
//! [`Cards::begin`] checks who asks and what, books the highest possible cost and hands out the
//! request for the model. [`Cards::finish`] takes what the API's call brought back, books the real
//! cost and checks the picture. Without the first step there is nothing to send, and each request
//! handed out can be finished once.
//! The text of a chat is neither stored nor logged; it is held in memory until the call is over.

use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Request, State},
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::{
    model::{Model, Returned, prepare},
    money::{Admission, Entry, Money, Outcome, RESERVED_FOR_MINUTES},
    pace::Pace,
    request::{CardRequest, Chat, Question, is_uuid},
    written::{Written, WrittenPictures},
};

const MAX_BODY_BYTES: usize = 256 * 1024;

/// Everything the two steps need.
pub struct Cards {
    /// Requests per account and minute, before the booking.
    pub pace: Pace,
    /// The switch: the accounts that may ask. Empty means off for everyone.
    pub accounts: HashSet<String>,
    /// Of these, the ones that may also ask about older chats. The others get pictures of new answers only.
    pub older_accounts: HashSet<String>,
    pub money: Money,
    pub model: Model,
    pub max_output_tokens: u32,
    pub open: OpenCalls,
    /// Pictures that came with a spoken answer.
    pub written: WrittenPictures,
    /// Set when the provider says that its credit is used up. Only a new start of the service clears it.
    pub credit_ended: AtomicBool,
}

/// The requests handed out and not finished yet.
#[derive(Default)]
pub struct OpenCalls(Mutex<HashMap<Uuid, Open>>);

struct Open {
    since: Instant,
    entry: Entry,
    attempt: i16,
    credit: Uuid,
    left: i64,
    language: String,
    /// The words of the chat; a picture may only show numbers that occur here.
    known: String,
}

impl OpenCalls {
    fn put(&self, open: Open) -> Option<Uuid> {
        let id = Uuid::new_v4();
        let mut calls = self.0.lock().ok()?;
        // Nobody finishes these any more; their booked amount stays the cost.
        let longest = Duration::from_secs(RESERVED_FOR_MINUTES.unsigned_abs() * 60);
        calls.retain(|_, call| call.since.elapsed() < longest);
        calls.insert(id, open);
        Some(id)
    }

    fn take(&self, id: Uuid) -> Option<Open> {
        self.0.lock().ok()?.remove(&id)
    }
}

/// Read the switch: account ids separated by commas.
///
/// # Errors
/// Returns the first entry that is not an account id.
pub fn accounts(list: &str) -> Result<HashSet<String>, String> {
    list.split(',')
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(|id| {
            is_uuid(id)
                .then(|| id.to_owned())
                .ok_or_else(|| id.to_owned())
        })
        .collect()
}

/// What the API brings back for a request that was handed out.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Finished {
    pub call_id: Uuid,
    pub result: Returned,
}

/// The two steps, open only to the holder of `token`.
pub fn router(cards: Arc<Cards>, token: &Zeroizing<String>) -> Router {
    let expected: [u8; 32] = Sha256::digest(token.as_bytes()).into();
    Router::new()
        .route("/internal/v1/cards/begin", post(begin))
        .route("/internal/v1/cards/finish", post(finish))
        .route("/internal/v1/cards/written", post(written))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(middleware::from_fn(
            move |request: Request, next: Next| async move {
                if holds(&request, &expected) {
                    next.run(request).await
                } else {
                    StatusCode::UNAUTHORIZED.into_response()
                }
            },
        ))
        .route("/healthz", get(|| async { StatusCode::NO_CONTENT }))
        .with_state(cards)
}

async fn begin(State(cards): State<Arc<Cards>>, body: Bytes) -> Response {
    match serde_json::from_slice(&body) {
        Ok(question) => Json(cards.begin(question).await).into_response(),
        // Without the reason, which could repeat words of the chat.
        Err(_) => StatusCode::BAD_REQUEST.into_response(),
    }
}

async fn finish(State(cards): State<Arc<Cards>>, body: Bytes) -> Response {
    let Ok(finished) = serde_json::from_slice(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    match cards.finish(finished).await {
        Some(answer) => Json(json!({"answer": answer})).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn written(State(cards): State<Arc<Cards>>, body: Bytes) -> Response {
    match serde_json::from_slice(&body) {
        Ok(written) => Json(json!({"wanted": cards.keep_written(written)})).into_response(),
        Err(_) => StatusCode::BAD_REQUEST.into_response(),
    }
}

/// Compared as hashes, so the time it takes says nothing about the token.
fn holds(request: &Request, expected: &[u8; 32]) -> bool {
    request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .is_some_and(|given| <[u8; 32]>::from(Sha256::digest(given)) == *expected)
}

/// The final answer of the first step; nothing is sent to a model.
fn no(status: &str, reason: &str) -> Value {
    json!({"answer": {"status": status, "reason": reason}})
}

fn unavailable() -> Value {
    json!({"answer": {"status": "failed", "reason": "unavailable", "retry": true}})
}

/// The limits said no.
fn refused(admission: Admission) -> Value {
    let reason = admission.reason.unwrap_or_default();
    let stopped = matches!(reason.as_str(), "account_limit" | "day_limit");
    let status = if stopped { "stopped" } else { "skipped" };
    json!({"answer": {"status": status, "reason": reason, "left": admission.left}})
}

impl Cards {
    /// Either `{"answer": …}`, and nothing may be sent, or `{"call_id": …, "request": …}` for one
    /// call that is already booked.
    pub async fn begin(&self, question: Question) -> Value {
        if !self.accounts.contains(&question.account_id) {
            return no("stopped", "switched_off");
        }
        if self.credit_ended.load(Ordering::Acquire) {
            return no("stopped", "credits_used_up");
        }
        let Some(request) = serde_json::from_value::<CardRequest>(question.request)
            .ok()
            .filter(CardRequest::valid)
        else {
            return json!({"answer": {"status": "failed", "reason": "invalid_request", "retry": false}});
        };
        let Some(chat) = question.chat.filter(Chat::private) else {
            return no("skipped", "not_allowed");
        };
        // Before the text is asked for, so nothing is booked and nothing goes to the model.
        if request.answer_id.is_none() && !self.older_accounts.contains(&question.account_id) {
            return no("stopped", "older_chats_off");
        }
        if request.answer_id.is_none() && !chat.among_the_newest() {
            return no("skipped", "not_newest");
        }
        if !self.pace.admits(&question.account_id) {
            return json!({"answer": {"status": "failed", "reason": "too_many_requests", "retry": true}});
        }
        // The device asks like this first, so that an account that is not on the list sends no text.
        let without_text = request.messages.is_empty();
        if without_text && request.answer_id.is_some() {
            return no("skipped", "no_text");
        }
        if !without_text && !question.privacy_checked {
            return no("skipped", "privacy_check");
        }
        // Nothing is booked for it: the answer's own model wrote it. Refused data falls through to the call.
        if let Some(answer) = &request.answer_id
            && let Some(data) = self.written.of(&question.account_id, answer)
            && let Some((title, picture)) = usable(&data, &request)
        {
            return json!({"answer": {"status": "ready", "title": title, "picture": picture}});
        }
        let (kind, id, chat_of_answer) = match request.answer_id {
            Some(answer) => ("new_answer", answer, Some(request.chat_id)),
            None => ("older_chat", request.chat_id, None),
        };
        let entry = Entry {
            account_id: question.account_id,
            kind,
            id,
            chat_of_answer,
        };
        let prepared = prepare(&self.model, &request.messages, self.max_output_tokens);
        // Each older chat is asked for like this first: one that is paid already sends no text.
        if without_text {
            return match self.money.look(&entry, prepared.upper_bound).await {
                Ok(admission) if admission.admitted => no("skipped", "no_text"),
                Ok(admission) => refused(admission),
                Err(_) => unavailable(),
            };
        }
        let Ok(admission) = self
            .money
            .reserve(&entry, request.retry, prepared.upper_bound)
            .await
        else {
            return unavailable();
        };
        let Some(attempt) = admission.attempt.filter(|_| admission.admitted) else {
            return refused(admission);
        };
        let not_sent = match self.money.reserve_credit(prepared.upper_bound).await {
            Ok(Some(credit)) => {
                let known: Vec<&str> = request
                    .messages
                    .iter()
                    .map(|message| message.content.as_str())
                    .collect();
                let open = Open {
                    since: Instant::now(),
                    entry: entry.clone(),
                    attempt,
                    credit,
                    left: admission.left,
                    language: request.language,
                    known: known.join("\n"),
                };
                match self.open.put(open) {
                    Some(id) => return json!({"call_id": id, "request": prepared.request}),
                    None => unavailable(),
                }
            }
            Ok(None) => no("stopped", "credits_used_up"),
            Err(_) => unavailable(),
        };
        self.settle(&entry, attempt, Outcome::NotSent, Some(0))
            .await;
        not_sent
    }

    /// Whether the account gets pictures; a picture that came along is kept for its device.
    pub fn keep_written(&self, written: Written) -> bool {
        let wanted = self.accounts.contains(&written.account_id);
        if wanted
            && let (Some(answer), Some(picture)) = (written.answer_id, written.picture)
            && is_uuid(&answer)
        {
            self.written.keep(written.account_id, answer, picture);
        }
        wanted
    }

    /// The answer for the device, or `None` when this request was never handed out or is over.
    pub async fn finish(&self, finished: Finished) -> Option<Value> {
        let call = self.open.take(finished.call_id)?;
        let result = finished.result;
        let credit_ended = result.provider_credit_is_used_up();
        if credit_ended {
            self.credit_ended.store(true, Ordering::Release);
            eprintln!("timeline cards: stopped, the provider says its credit is used up");
        }
        let cost = result.cost_microusd(&self.model);
        if let Some(cost) = cost
            && self.money.settle_credit(call.credit, cost).await.is_err()
        {
            eprintln!("timeline cards: provider credit could not be settled");
        }
        let card = result
            .data(self.max_output_tokens)
            .and_then(|data| checked(data, &call.language, &call.known));
        let outcome = if card.is_some() {
            Outcome::Done
        } else if credit_ended {
            Outcome::NotSent
        } else {
            Outcome::Failed
        };
        let settled = self.settle(&call.entry, call.attempt, outcome, cost).await;
        let left = settled.unwrap_or(call.left);
        Some(match card {
            Some(card) => {
                json!({"status": "ready", "title": card.title, "picture": card.picture, "left": left})
            }
            None if credit_ended => {
                json!({"status": "stopped", "reason": "credits_used_up", "left": left})
            }
            None => {
                // An older chat is paid once, whatever came of it.
                let retry = call.entry.kind == "new_answer" && call.attempt == 1;
                json!({"status": "failed", "reason": "model", "retry": retry, "left": left})
            }
        })
    }

    async fn settle(
        &self,
        entry: &Entry,
        attempt: i16,
        outcome: Outcome,
        cost: Option<u64>,
    ) -> Option<i64> {
        let settled = self.money.settle(entry, attempt, outcome, cost).await.ok();
        if settled.is_none() {
            // The booked amount stays, so the limits still hold.
            eprintln!("timeline cards: a booking could not be settled");
        }
        settled
    }
}

/// A picture that came with the answer, after the same check as one from the separate call. Its title is its
/// topic, or its big words: the model of the answer gives no other one, and a device needs none here.
fn usable(data: &Value, request: &CardRequest) -> Option<(String, Value)> {
    let known: Vec<&str> = request
        .messages
        .iter()
        .map(|m| m.content.as_str())
        .collect();
    match openmates_answer_picture::picture(data, &request.language, &known.join("\n")) {
        Ok(picture) => {
            let title = ["about", "title", "answer", "value"]
                .iter()
                .find_map(|name| picture[name].as_str())?
                .to_owned();
            Some((title, picture))
        }
        Err(reason) => {
            eprintln!("timeline cards: written picture not usable: {reason:?}");
            None
        }
    }
}

/// The model's data after the check of the shared library, which also shortens a long title.
/// The log names a rule and a field of the shared forms, never words or numbers of the chat.
fn checked(data: &Value, language: &str, known: &str) -> Option<openmates_answer_picture::Card> {
    match openmates_answer_picture::card(data, language, known) {
        Ok(card) => {
            let fields = card.fields.join(", ");
            if let Some(reason) = &card.left_out {
                eprintln!("timeline cards: picture left out: {reason:?} in {fields}");
            } else if !fields.is_empty() {
                eprintln!("timeline cards: picture without {fields}");
            }
            Some(card)
        }
        Err(reason) => {
            eprintln!("timeline cards: answer not usable: {reason:?}");
            None
        }
    }
}
