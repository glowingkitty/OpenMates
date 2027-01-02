//! The warm model session of one call: early answers, choice and streaming.
//!
//! One task owns all state. Model requests run beside it and report back with
//! their attempt number, so a dropped attempt can never add text to another
//! turn. An early answer is released only after the finished words arrived, are
//! the same words, and were asked with the identical context.

use std::time::Duration;

use reqwest::Client;
use tokio::sync::mpsc;
use tokio::task::{AbortHandle, JoinSet};
use tokio::time::{Instant, sleep_until, timeout};

use crate::marker::{Screen, Screened};
use crate::protocol::{Context, Event, Request, Route, Usage};
use crate::provider::{ProviderError, Step, ask};
use crate::words::{same_words, spoken_words};

/// Words must stand still this long before a model starts on them.
const SETTLE: Duration = Duration::from_millis(80);
/// After a confirmed pause the last words arrive in one burst.
const QUIET_SETTLE: Duration = Duration::from_millis(15);
/// Early answers running at the same time; older ones are dropped first.
const MAX_RUNNING: usize = 2;
/// Early answers per turn, a bound on model cost for long speech.
const MAX_EARLY: usize = 12;
/// More early answers allowed after a confirmed pause, so that a long question
/// that used up the bound still gets one on its last words.
const QUIET_EARLY: usize = 3;
/// Early answers need at least this many words.
const MIN_EARLY_WORDS: usize = 2;
/// Finished questions whose answers may still be streaming. Speaking over an
/// answer stops only its sound, so its text continues beside the next question.
const MAX_ANSWERING: usize = 2;
/// Longest wait for the first text before the next permitted model is asked.
const FIRST_TEXT: Duration = Duration::from_millis(2500);
/// Longest pause inside an answer.
const NEXT_TEXT: Duration = Duration::from_secs(10);
const CONNECT: Duration = Duration::from_secs(3);
const KEEP_ALIVE: Duration = Duration::from_secs(300);

/// Report of a model request to the owning task.
enum Report {
    Route {
        index: usize,
        usable: bool,
    },
    Text {
        attempt: u64,
        text: String,
    },
    Done {
        attempt: u64,
        route: usize,
        usage: Usage,
    },
    Failed {
        attempt: u64,
        error: ProviderError,
    },
}

struct Attempt {
    number: u64,
    words: String,
    started: Instant,
    released: bool,
    screen: Screen,
    held: String,
    /// The model hands the question over instead of answering it.
    handoff: bool,
    outcome: Option<Outcome>,
    task: AbortHandle,
}

#[derive(Clone)]
enum Outcome {
    Done { route: usize, usage: Usage },
    Failed(ProviderError),
}

struct Turn {
    id: String,
    context: Context,
    latest: String,
    settle_at: Option<Instant>,
    quiet: bool,
    early_count: usize,
    attempts: Vec<Attempt>,
}

struct Session {
    client: Client,
    events: mpsc::UnboundedSender<Event>,
    routes: Vec<Route>,
    refused: Vec<bool>,
    context: Option<Context>,
    /// Turn whose words are still arriving.
    listening: Option<Turn>,
    /// Turns with finished words, oldest first; each has one released attempt.
    answering: Vec<Turn>,
    next_attempt: u64,
    reports: mpsc::Sender<Report>,
    tasks: JoinSet<()>,
}

/// Create the HTTP client shared by all model requests of the call.
///
/// Providers are reached directly, or through the outbound gateway named in
/// `HTTPS_PROXY` when the server itself has to use one.
///
/// # Errors
/// Fails when the gateway address is invalid or the TLS setup is broken.
pub(crate) fn client() -> reqwest::Result<Client> {
    let mut builder = Client::builder().no_proxy();
    if let Some(gateway) = std::env::var("HTTPS_PROXY")
        .ok()
        .filter(|url| !url.is_empty())
    {
        builder = builder.proxy(reqwest::Proxy::https(gateway)?);
    }
    builder
        .connect_timeout(CONNECT)
        .pool_idle_timeout(KEEP_ALIVE)
        .http2_keep_alive_interval(Duration::from_secs(20))
        .http2_keep_alive_while_idle(true)
        .tcp_nodelay(true)
        .redirect(reqwest::redirect::Policy::none())
        .build()
}

/// Serve model requests until the call drops its sender.
pub(crate) async fn serve(
    client: Client,
    mut requests: mpsc::UnboundedReceiver<Request>,
    events: mpsc::UnboundedSender<Event>,
) {
    let (reports, mut inbox) = mpsc::channel(256);
    let mut session = Session {
        client,
        events,
        routes: Vec::new(),
        refused: Vec::new(),
        context: None,
        listening: None,
        answering: Vec::new(),
        next_attempt: 0,
        reports,
        tasks: JoinSet::new(),
    };
    loop {
        let settle_at = session.listening.as_ref().and_then(|turn| turn.settle_at);
        tokio::select! {
            request = requests.recv() => match request {
                None => return,
                Some(request) => session.request(request),
            },
            Some(report) = inbox.recv() => session.report(report),
            () = sleep_until(settle_at.unwrap_or_else(Instant::now)), if settle_at.is_some() => {
                session.start_early();
            }
            Some(_) = session.tasks.join_next(), if !session.tasks.is_empty() => {}
        }
    }
}

impl Session {
    fn emit(&self, event: Event) {
        // The receiver is gone only when the call has ended.
        let _ = self.events.send(event);
    }

    fn request(&mut self, request: Request) {
        match request {
            Request::Open {
                routes,
                context,
                warm,
            } => {
                self.refused = vec![false; routes.len()];
                self.routes = routes;
                self.context = Some(context);
                if warm {
                    for index in 0..self.routes.len() {
                        self.warm(index);
                    }
                }
            }
            Request::Context { turn, context } => {
                self.context = Some(context.clone());
                if let Some(current) = self
                    .listen_to(&turn)
                    .filter(|current| current.context != context)
                {
                    drop_attempts(current);
                    current.context = context;
                    if !current.latest.is_empty() {
                        current.settle_at = Some(Instant::now());
                    }
                }
            }
            Request::Partial { turn, text, quiet } => {
                if let Some(current) = self.listen_to(&turn) {
                    let fresh = current.latest != text || (quiet && !current.quiet);
                    current.quiet = quiet;
                    if fresh {
                        current.latest = text;
                        let settle = if quiet { QUIET_SETTLE } else { SETTLE };
                        current.settle_at = Some(Instant::now() + settle);
                    }
                }
            }
            Request::Final { turn, text } => self.finish_words(&turn, text),
            Request::Cancel { turn } => {
                if let Some(mut current) = self.listening.take_if(|current| current.id == turn) {
                    drop_attempts(&mut current);
                }
                if let Some(index) = self.answering.iter().position(|current| current.id == turn) {
                    drop_attempts(&mut self.answering.remove(index));
                }
            }
        }
    }

    /// Listen to turn `id`, dropping other unfinished words. A turn whose words
    /// are already finished is not reopened.
    fn listen_to(&mut self, id: &str) -> Option<&mut Turn> {
        if self.answering.iter().any(|turn| turn.id == id) {
            return None;
        }
        if self.listening.as_ref().is_none_or(|turn| turn.id != id) {
            if let Some(mut previous) = self.listening.take() {
                drop_attempts(&mut previous);
            }
            self.listening = self.context.clone().map(|context| Turn {
                id: id.to_owned(),
                context,
                latest: String::new(),
                settle_at: None,
                quiet: false,
                early_count: 0,
                attempts: Vec::new(),
            });
        }
        self.listening.as_mut()
    }

    /// Open the connection and fill the provider's prompt cache for one route.
    fn warm(&mut self, index: usize) {
        let Some(mut context) = self.context.clone() else {
            return;
        };
        // Synthetic words only: preparation never contains what the caller said.
        context.history.clear();
        let (client, route, reports) = (
            self.client.clone(),
            self.routes[index].clone(),
            self.reports.clone(),
        );
        self.tasks.spawn(async move {
            let usable = match ask(&client, &route, &context, "Hello").await {
                Ok(mut answer) => matches!(timeout(NEXT_TEXT, answer.next()).await, Ok(Ok(_))),
                Err(_) => false,
            };
            // The session may already have ended; nobody needs the report then.
            let _ = reports.send(Report::Route { index, usable }).await;
        });
    }

    fn start_early(&mut self) {
        let Some(mut turn) = self.listening.take() else {
            return;
        };
        turn.settle_at = None;
        let bound = MAX_EARLY + if turn.quiet { QUIET_EARLY } else { 0 };
        if turn.early_count >= bound
            || spoken_words(&turn.latest).len() < MIN_EARLY_WORDS
            || turn
                .attempts
                .iter()
                .any(|attempt| same_words(&attempt.words, &turn.latest))
        {
            self.listening = Some(turn);
            return;
        }
        turn.early_count += 1;
        while turn.attempts.len() >= MAX_RUNNING {
            turn.attempts.remove(0).task.abort();
        }
        let id = turn.id.clone();
        self.start_attempt(&mut turn);
        self.listening = Some(turn);
        self.emit(Event::Speculated { turn: id });
    }

    fn start_attempt(&mut self, turn: &mut Turn) {
        self.next_attempt += 1;
        let number = self.next_attempt;
        let routes: Vec<(usize, Route)> = self
            .routes
            .iter()
            .cloned()
            .enumerate()
            .filter(|(index, _)| !self.refused[*index])
            .collect();
        let (client, reports) = (self.client.clone(), self.reports.clone());
        let (context, words) = (turn.context.clone(), turn.latest.clone());
        let task = self.tasks.spawn(async move {
            let report = answer(&client, &routes, &context, &words, number, &reports).await;
            // The session may already have ended; nobody needs the report then.
            let _ = reports.send(report).await;
        });
        turn.attempts.push(Attempt {
            number,
            words: turn.latest.clone(),
            started: Instant::now(),
            released: false,
            screen: Screen::default(),
            held: String::new(),
            handoff: false,
            outcome: None,
            task,
        });
    }

    fn finish_words(&mut self, id: &str, text: String) {
        if self.answering.iter().any(|turn| turn.id == id) {
            return;
        }
        self.listen_to(id);
        let Some(mut turn) = self.listening.take() else {
            return self.emit(Event::Failed {
                turn: id.to_owned(),
                category: "not_open",
            });
        };
        self.make_room();
        turn.settle_at = None;
        turn.latest = text;
        // A failed early answer is no reason to skip the exact request.
        let kept = turn.attempts.iter().rposition(|attempt| {
            same_words(&attempt.words, &turn.latest)
                && !matches!(attempt.outcome, Some(Outcome::Failed(_)))
        });
        let kept = kept.map(|index| turn.attempts.swap_remove(index));
        drop_attempts(&mut turn);
        let early = kept.is_some();
        match kept {
            Some(attempt) => turn.attempts.push(attempt),
            None => self.start_attempt(&mut turn),
        }
        let Some(attempt) = turn.attempts.first_mut() else {
            return;
        };
        attempt.released = true;
        let ahead = attempt.started.elapsed();
        let (held, outcome) = (std::mem::take(&mut attempt.held), attempt.outcome.clone());
        let handoff = attempt.handoff;
        self.answering.push(turn);
        self.emit(Event::Selected {
            turn: id.to_owned(),
            early,
            ahead,
        });
        if handoff {
            self.emit(Event::Handoff {
                turn: id.to_owned(),
            });
        }
        if !held.is_empty() {
            self.emit(Event::Delta {
                turn: id.to_owned(),
                text: held,
            });
        }
        if let Some(outcome) = outcome {
            self.conclude(id, outcome);
        }
    }

    /// Keep the number of answering turns bounded: a completed one leaves first,
    /// otherwise the oldest is ended and reported.
    fn make_room(&mut self) {
        if self.answering.len() < MAX_ANSWERING {
            return;
        }
        let completed = self.answering.iter().position(|turn| {
            turn.attempts
                .iter()
                .all(|attempt| attempt.outcome.is_some())
        });
        let mut turn = self.answering.remove(completed.unwrap_or(0));
        drop_attempts(&mut turn);
        if completed.is_some() {
            return;
        }
        self.emit(Event::Failed {
            turn: turn.id,
            category: "replaced",
        })
    }

    fn conclude(&self, id: &str, outcome: Outcome) {
        match outcome {
            Outcome::Done { route, usage } => {
                let route = self.routes[route].id.clone();
                self.emit(Event::Done {
                    turn: id.to_owned(),
                    route,
                    usage,
                })
            }
            Outcome::Failed(error) => self.emit(Event::Failed {
                turn: id.to_owned(),
                category: error.code(),
            }),
        }
    }

    fn report(&mut self, report: Report) {
        let (number, text, outcome) = match report {
            Report::Route { index, usable } => {
                self.refused[index] = !usable;
                let route = self.routes[index].id.clone();
                return self.emit(Event::Route { route, usable });
            }
            Report::Text { attempt, text } => (attempt, text, None),
            Report::Done {
                attempt,
                route,
                usage,
            } => (attempt, String::new(), Some(Outcome::Done { route, usage })),
            Report::Failed { attempt, error } => {
                (attempt, String::new(), Some(Outcome::Failed(error)))
            }
        };
        // Reports of dropped attempts can still be queued; they end here.
        let Some((id, attempt)) = self
            .listening
            .iter_mut()
            .chain(&mut self.answering)
            .find_map(|turn| {
                let id = turn.id.clone();
                turn.attempts
                    .iter_mut()
                    .find(|attempt| attempt.number == number)
                    .map(|attempt| (id, attempt))
            })
        else {
            return;
        };
        if attempt.outcome.is_some() {
            return;
        }
        let mut release = String::new();
        let mut handoff = false;
        if outcome.is_some() {
            release = attempt.screen.finish();
        } else {
            match attempt.screen.push(&text) {
                Screened::Hold => {}
                Screened::Release(text) => release = text,
                Screened::Handoff(text) => {
                    handoff = true;
                    attempt.handoff = true;
                    release = text;
                }
            }
        }
        attempt.outcome.clone_from(&outcome);
        if !attempt.released {
            attempt.held.push_str(&release);
            return;
        }
        if handoff {
            self.emit(Event::Handoff { turn: id.clone() });
        }
        if !release.is_empty() {
            self.emit(Event::Delta {
                turn: id.clone(),
                text: release,
            });
        }
        if let Some(outcome) = outcome {
            self.conclude(&id, outcome);
        }
    }
}

fn drop_attempts(turn: &mut Turn) {
    for attempt in turn.attempts.drain(..) {
        attempt.task.abort();
    }
}

/// Ask the permitted models in order. Once text was sent, no other model may
/// continue it.
async fn answer(
    client: &Client,
    routes: &[(usize, Route)],
    context: &Context,
    words: &str,
    attempt: u64,
    reports: &mpsc::Sender<Report>,
) -> Report {
    let mut last = ProviderError::Refused;
    for (index, route) in routes {
        let first = timeout(FIRST_TEXT, async {
            let mut answer = ask(client, route, context, words).await?;
            let step = answer.next().await?;
            Ok::<_, ProviderError>((answer, step))
        })
        .await
        .unwrap_or(Err(ProviderError::Transport));
        let (mut stream, mut step) = match first {
            Ok((_, Step::End(_))) => {
                last = ProviderError::Incomplete;
                continue;
            }
            Ok(started) => started,
            Err(error) => {
                last = error;
                continue;
            }
        };
        loop {
            match step {
                Step::Text(text) => {
                    if reports.send(Report::Text { attempt, text }).await.is_err() {
                        return Report::Failed {
                            attempt,
                            error: ProviderError::Transport,
                        };
                    }
                }
                Step::End(usage) => {
                    return Report::Done {
                        attempt,
                        route: *index,
                        usage,
                    };
                }
            }
            step = match timeout(NEXT_TEXT, stream.next()).await {
                Ok(Ok(step)) => step,
                Ok(Err(error)) => return Report::Failed { attempt, error },
                Err(_) => {
                    return Report::Failed {
                        attempt,
                        error: ProviderError::Transport,
                    };
                }
            };
        }
    }
    Report::Failed {
        attempt,
        error: last,
    }
}
