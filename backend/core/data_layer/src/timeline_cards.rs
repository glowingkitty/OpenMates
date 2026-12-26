//! Money guard for the pictures and short titles of older chats and of new answers.
//!
//! The operator pays for these model calls, never the person. Before each call the timeline service
//! reserves the highest possible cost here; afterwards it settles the real one. The limits are
//! settings of this service, so no caller can raise them. The row of the current day is locked
//! first in every transaction, which puts all reservations of all accounts in one line.
//! Only the account, the id of the chat or answer, a state and amounts are stored; the database
//! deletes them together with the account.
//! Specification: `feature.timeline-older-chats`.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgConnection, PgPool};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::{
    REQUEST_TIMEOUT, State as Workload, permits::BoundedAcquire, postgres::database_error,
};

/// The operator's limits, read once at start.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Limits {
    /// Older chats one account may have prepared, for ever.
    older_chats: i64,
    /// New answers one account may have prepared, for ever.
    new_answers: i64,
    /// All attempts of one account together, for ever.
    account_microusd: i64,
    /// All accounts together per UTC day.
    day_microusd: i64,
}

impl Limits {
    /// Setting names in the order of the fields, each with the value of an unset setting.
    pub(crate) const SETTINGS: [(&'static str, i64); 4] = [
        ("OPENMATES_DATA_TIMELINE_CARDS_MAX_CHATS", 20),
        ("OPENMATES_DATA_TIMELINE_CARDS_MAX_ANSWERS", 0),
        ("OPENMATES_DATA_TIMELINE_CARDS_ACCOUNT_MICROUSD", 1_000_000),
        ("OPENMATES_DATA_TIMELINE_CARDS_DAY_MICROUSD", 5_000_000),
    ];

    /// Read the limits through `lookup`.
    ///
    /// # Errors
    /// Returns the name of a setting that is not a whole number of zero or more; the service
    /// then does not start instead of running without a limit.
    pub(crate) fn read(
        lookup: impl Fn(&'static str) -> Option<String>,
    ) -> Result<Self, &'static str> {
        let value = |(name, unset): (&'static str, i64)| match lookup(name) {
            None => Ok(unset),
            Some(text) => text
                .parse::<i64>()
                .ok()
                .filter(|limit| *limit >= 0)
                .ok_or(name),
        };
        let [chats, answers, account, day] = Self::SETTINGS;
        Ok(Self {
            older_chats: value(chats)?,
            new_answers: value(answers)?,
            account_microusd: value(account)?,
            day_microusd: value(day)?,
        })
    }
}

#[derive(Clone)]
struct Guard {
    workload: Workload,
    limits: Limits,
}

/// What a picture and a short title are made for; each kind has its own count.
#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
enum Kind {
    OlderChat,
    NewAnswer,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::OlderChat => "older_chat",
            Self::NewAnswer => "new_answer",
        }
    }

    fn limit(self, limits: &Limits) -> i64 {
        match self {
            Self::OlderChat => limits.older_chats,
            Self::NewAnswer => limits.new_answers,
        }
    }

    /// An older chat is paid once, also when its result was lost. A new answer may be asked for once more.
    fn attempts(self) -> i16 {
        match self {
            Self::OlderChat => 1,
            Self::NewAnswer => 2,
        }
    }
}

/// A call that never reported back counts as paid; after this time it is no longer waited for.
const ABANDONED_AFTER_SECONDS: i64 = 300;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reserve {
    account_id: String,
    kind: Kind,
    entry_id: String,
    /// The chat of a new answer. It then counts as paid as an older chat too.
    #[serde(default)]
    chat_id: Option<String>,
    upper_bound_microusd: i64,
    /// The device says that the finished result never reached it. Counts for a new answer only.
    retry: bool,
    /// Only the decision is wanted: nothing is booked, and the text of the chat was not sent yet.
    #[serde(default)]
    only_look: bool,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    /// The model answered with a usable result.
    Done,
    /// The model was called without a usable result.
    Failed,
    /// Nothing was sent to a model, so the attempt does not count.
    NotSent,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Settle {
    account_id: String,
    kind: Kind,
    entry_id: String,
    attempt: i16,
    outcome: Outcome,
    /// `None` when the cost is unknown: the reserved amount then stays as the cost.
    actual_microusd: Option<i64>,
}

/// Why no model may be called for this chat now.
#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
enum Refusal {
    AlreadyDone,
    Running,
    AccountLimit,
    DayLimit,
}

#[derive(Serialize, PartialEq, Debug)]
struct Admission {
    admitted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<Refusal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attempt: Option<i16>,
    /// Entries of this kind the account may still ask for the first time.
    left: i64,
}

#[derive(Serialize)]
struct Settled {
    left: i64,
}

#[derive(FromRow, Clone)]
struct Run {
    state: String,
    attempts: i16,
    held_microusd: i64,
    held_day: String,
    abandoned: bool,
}

/// What is committed before this request.
struct Totals {
    chats: i64,
    account_microusd: i64,
    day_microusd: i64,
}

/// Decide about one entry; `entries` is how many of its kind an account may have, `attempts` how often one may be paid.
/// Returns the number of the attempt that may run now.
fn decide(
    limits: &Limits,
    entries: i64,
    attempts: i16,
    run: Option<&Run>,
    totals: &Totals,
    upper: i64,
    retry: bool,
) -> Result<i16, Refusal> {
    let attempt = match run {
        None => 1,
        Some(run) => {
            if run.state == "running" && !run.abandoned {
                return Err(Refusal::Running);
            }
            if run.attempts >= attempts || (run.state == "done" && !retry) {
                return Err(Refusal::AlreadyDone);
            }
            run.attempts + 1
        }
    };
    if (run.is_none() && totals.chats >= entries)
        || totals.account_microusd.saturating_add(upper) > limits.account_microusd
    {
        return Err(Refusal::AccountLimit);
    }
    if totals.day_microusd.saturating_add(upper) > limits.day_microusd {
        return Err(Refusal::DayLimit);
    }
    Ok(attempt)
}

fn valid_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte),
        })
}

/// Register both operations behind one workload token and a role that knows two tables.
pub(crate) fn router(pool: PgPool, token: Zeroizing<String>, limits: Limits) -> Router {
    Router::new()
        .route("/internal/v1/timeline-cards/reserve", post(reserve))
        .route("/internal/v1/timeline-cards/settle", post(settle))
        .layer(DefaultBodyLimit::max(1024))
        .with_state(Guard {
            workload: Workload {
                pool,
                read_token: Arc::new(token),
                permits: Arc::new(Semaphore::new(2)),
            },
            limits,
        })
}

async fn reserve(
    State(Guard { workload, limits }): State<Guard>,
    headers: HeaderMap,
    body: Result<Json<Reserve>, JsonRejection>,
) -> Result<Json<Admission>, StatusCode> {
    workload.authorize(&headers)?;
    let Json(request) = body.map_err(|rejection| rejection.status())?;
    if !valid_id(&request.account_id)
        || !valid_id(&request.entry_id)
        || request.chat_id.as_deref().is_some_and(|id| !valid_id(id))
        || request.upper_bound_microusd <= 0
    {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }
    let _permit = permit(&workload).await?;
    let admission = tokio::time::timeout(REQUEST_TIMEOUT, async {
        let mut transaction = workload.pool.begin().await.map_err(database_error)?;
        let admission = reserve_locked(&mut transaction, &limits, &request).await?;
        transaction.commit().await.map_err(database_error)?;
        Ok::<_, StatusCode>(admission)
    })
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)??;
    Ok(Json(admission))
}

async fn reserve_locked(
    connection: &mut PgConnection,
    limits: &Limits,
    request: &Reserve,
) -> Result<Admission, StatusCode> {
    let day: String = sqlx::query_scalar("SELECT ((now() AT TIME ZONE 'UTC')::date)::text")
        .fetch_one(&mut *connection)
        .await
        .map_err(database_error)?;
    sqlx::query(
        "INSERT INTO public.timeline_card_days (day) VALUES ($1::date) ON CONFLICT (day) DO NOTHING",
    )
    .bind(&day)
    .execute(&mut *connection)
    .await
    .map_err(database_error)?;
    let day_microusd = lock_day(connection, &day).await?;
    let run = lock_run(
        connection,
        &request.account_id,
        request.kind,
        &request.entry_id,
    )
    .await?;
    let (chats, account_microusd): (i64, i64) = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE kind = $2 AND held_microusd + cost_microusd > 0),
                coalesce(sum(held_microusd + cost_microusd), 0)::bigint
           FROM public.timeline_card_runs WHERE account_id = $1::uuid",
    )
    .bind(&request.account_id)
    .bind(request.kind.name())
    .fetch_one(&mut *connection)
    .await
    .map_err(database_error)?;
    let totals = Totals {
        chats,
        account_microusd,
        day_microusd,
    };
    let entries = request.kind.limit(limits);
    let attempt = match decide(
        limits,
        entries,
        request.kind.attempts(),
        run.as_ref(),
        &totals,
        request.upper_bound_microusd,
        request.retry,
    ) {
        Ok(attempt) => attempt,
        Err(reason) => {
            return Ok(Admission {
                admitted: false,
                reason: Some(reason),
                attempt: None,
                left: (entries - chats).max(0),
            });
        }
    };
    if request.only_look {
        return Ok(Admission {
            admitted: true,
            reason: None,
            attempt: None,
            left: (entries - chats).max(0),
        });
    }
    // A hold that was never settled becomes cost: the abandoned call may have been paid.
    sqlx::query(
        "INSERT INTO public.timeline_card_runs AS run
             (account_id, kind, entry_id, state, attempts, held_microusd, cost_microusd, held_day, started_at)
         VALUES ($1::uuid, $6, $2::uuid, 'running', $3, $4, 0, $5::date, now())
         ON CONFLICT (account_id, kind, entry_id) DO UPDATE SET
             state = 'running', attempts = excluded.attempts,
             cost_microusd = run.cost_microusd + run.held_microusd,
             held_microusd = excluded.held_microusd, held_day = excluded.held_day,
             started_at = excluded.started_at",
    )
    .bind(&request.account_id)
    .bind(&request.entry_id)
    .bind(attempt)
    .bind(request.upper_bound_microusd)
    .bind(&day)
    .bind(request.kind.name())
    .execute(&mut *connection)
    .await
    .map_err(database_error)?;
    change_day(connection, &day, request.upper_bound_microusd).await?;
    if let (Kind::NewAnswer, Some(chat_id)) = (request.kind, &request.chat_id) {
        mark_chat_as_paid(connection, &request.account_id, chat_id, &day).await?;
    }
    Ok(Admission {
        admitted: true,
        reason: None,
        attempt: Some(attempt),
        left: (entries - chats - i64::from(run.is_none())).max(0),
    })
}

/// The picture of a new answer is also the picture of its chat, so no other device may have the chat
/// paid once more as an older one. The mark costs nothing and takes no place of the older chats. It
/// stays when the call is never sent: rather one picture less than one paid twice.
async fn mark_chat_as_paid(
    connection: &mut PgConnection,
    account_id: &str,
    chat_id: &str,
    day: &str,
) -> Result<(), StatusCode> {
    sqlx::query(
        "INSERT INTO public.timeline_card_runs
             (account_id, kind, entry_id, state, attempts, held_microusd, cost_microusd, held_day, started_at)
         VALUES ($1::uuid, $3, $2::uuid, 'done', 1, 0, 0, $4::date, now())
         ON CONFLICT (account_id, kind, entry_id) DO NOTHING",
    )
    .bind(account_id)
    .bind(chat_id)
    .bind(Kind::OlderChat.name())
    .bind(day)
    .execute(connection)
    .await
    .map_err(database_error)?;
    Ok(())
}

async fn settle(
    State(Guard { workload, limits }): State<Guard>,
    headers: HeaderMap,
    body: Result<Json<Settle>, JsonRejection>,
) -> Result<Json<Settled>, StatusCode> {
    workload.authorize(&headers)?;
    let Json(request) = body.map_err(|rejection| rejection.status())?;
    if !valid_id(&request.account_id)
        || !valid_id(&request.entry_id)
        || request.actual_microusd.is_some_and(|amount| amount < 0)
        || (request.outcome == Outcome::NotSent && request.actual_microusd != Some(0))
    {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }
    let _permit = permit(&workload).await?;
    let chats = tokio::time::timeout(REQUEST_TIMEOUT, async {
        let mut transaction = workload.pool.begin().await.map_err(database_error)?;
        settle_locked(&mut transaction, &request).await?;
        let chats: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM public.timeline_card_runs
              WHERE account_id = $1::uuid AND kind = $2 AND held_microusd + cost_microusd > 0",
        )
        .bind(&request.account_id)
        .bind(request.kind.name())
        .fetch_one(&mut *transaction)
        .await
        .map_err(database_error)?;
        transaction.commit().await.map_err(database_error)?;
        Ok::<_, StatusCode>(chats)
    })
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)??;
    Ok(Json(Settled {
        left: (request.kind.limit(&limits) - chats).max(0),
    }))
}

/// Replace the hold of exactly this attempt by its cost. 409 when the attempt is no longer open.
async fn settle_locked(connection: &mut PgConnection, request: &Settle) -> Result<(), StatusCode> {
    // The day is locked before the row, in the same order as a reservation.
    let day: String = sqlx::query_scalar(
        "SELECT held_day::text FROM public.timeline_card_runs
          WHERE account_id = $1::uuid AND kind = $3 AND entry_id = $2::uuid",
    )
    .bind(&request.account_id)
    .bind(&request.entry_id)
    .bind(request.kind.name())
    .fetch_optional(&mut *connection)
    .await
    .map_err(database_error)?
    .ok_or(StatusCode::CONFLICT)?;
    lock_day(connection, &day).await?;
    let run = lock_run(
        connection,
        &request.account_id,
        request.kind,
        &request.entry_id,
    )
    .await?
    .filter(|run| run.state == "running" && run.attempts == request.attempt && run.held_day == day)
    .ok_or(StatusCode::CONFLICT)?;
    let actual = request.actual_microusd.unwrap_or(run.held_microusd);
    change_day(connection, &day, actual - run.held_microusd).await?;
    let query = if request.outcome != Outcome::NotSent {
        sqlx::query(
            "UPDATE public.timeline_card_runs
                SET state = $3, held_microusd = 0, cost_microusd = cost_microusd + $4
              WHERE account_id = $1::uuid AND kind = $5 AND entry_id = $2::uuid",
        )
        .bind(&request.account_id)
        .bind(&request.entry_id)
        .bind(if request.outcome == Outcome::Done {
            "done"
        } else {
            "failed"
        })
        .bind(actual)
        .bind(request.kind.name())
    } else if run.attempts == 1 {
        sqlx::query(
            "DELETE FROM public.timeline_card_runs
              WHERE account_id = $1::uuid AND kind = $3 AND entry_id = $2::uuid",
        )
        .bind(&request.account_id)
        .bind(&request.entry_id)
        .bind(request.kind.name())
    } else {
        sqlx::query(
            "UPDATE public.timeline_card_runs
                SET state = 'failed', held_microusd = 0, attempts = attempts - 1
              WHERE account_id = $1::uuid AND kind = $3 AND entry_id = $2::uuid",
        )
        .bind(&request.account_id)
        .bind(&request.entry_id)
        .bind(request.kind.name())
    };
    query.execute(connection).await.map_err(database_error)?;
    Ok(())
}

async fn permit(workload: &Workload) -> Result<tokio::sync::SemaphorePermit<'_>, StatusCode> {
    workload
        .permits
        .acquire_bounded()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
}

async fn lock_day(connection: &mut PgConnection, day: &str) -> Result<i64, StatusCode> {
    sqlx::query_scalar(
        "SELECT committed_microusd FROM public.timeline_card_days WHERE day = $1::date FOR UPDATE",
    )
    .bind(day)
    .fetch_one(connection)
    .await
    .map_err(database_error)
}

async fn change_day(connection: &mut PgConnection, day: &str, by: i64) -> Result<(), StatusCode> {
    sqlx::query(
        "UPDATE public.timeline_card_days SET committed_microusd = committed_microusd + $2
          WHERE day = $1::date",
    )
    .bind(day)
    .bind(by)
    .execute(connection)
    .await
    .map_err(database_error)?;
    Ok(())
}

async fn lock_run(
    connection: &mut PgConnection,
    account: &str,
    kind: Kind,
    entry: &str,
) -> Result<Option<Run>, StatusCode> {
    sqlx::query_as(
        "SELECT state, attempts, held_microusd, held_day::text AS held_day,
                started_at < now() - make_interval(secs => $3) AS abandoned
           FROM public.timeline_card_runs
          WHERE account_id = $1::uuid AND kind = $4 AND entry_id = $2::uuid FOR UPDATE",
    )
    .bind(account)
    .bind(entry)
    .bind(ABANDONED_AFTER_SECONDS as f64)
    .bind(kind.name())
    .fetch_optional(connection)
    .await
    .map_err(database_error)
}

#[cfg(test)]
#[path = "timeline_cards_tests.rs"]
mod timeline_cards_tests;
