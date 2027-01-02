//! Owns one call: reads the API's messages and gives each to its turn.
//!
//! Turns, the model session and the output run as separate tasks. The process
//! ends when the API closes its input, or after a hang-up once the answers
//! that were already being spoken are complete.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader, Lines};
use tokio::sync::mpsc;
use tokio::task::JoinSet;
use tokio::time::{Instant, sleep_until};

use crate::host::Host;
use crate::prompt::Prompt;
use crate::protocol::{Event, Request};
use crate::routes::connect;
use crate::session;
use crate::turn::{Shared, Step, Turn};
use crate::wire::{Input, Setup};

/// Questions kept at the same time; the oldest is dropped first.
const MAX_TURNS: usize = 8;
/// Longest time a spoken answer may complete after the call ended.
const AFTER_CALL: Duration = Duration::from_secs(10);

fn broken(what: &'static str) -> std::io::Error {
    // The line itself can hold conversation text and stays out of the error.
    std::io::Error::new(std::io::ErrorKind::InvalidData, what)
}

async fn next<R: AsyncRead + Unpin>(
    lines: &mut Lines<BufReader<R>>,
) -> std::io::Result<Option<Input>> {
    match lines.next_line().await? {
        None => Ok(None),
        Some(line) => serde_json::from_str(&line)
            .map(Some)
            .map_err(|_| broken("invalid message")),
    }
}

struct Call {
    shared: Arc<Shared>,
    host: Host,
    turns: Vec<(String, mpsc::UnboundedSender<Step>)>,
    running: JoinSet<()>,
}

/// Serve one call.
///
/// # Errors
/// Fails when the pipes break or the API sends something that is not part of
/// the protocol. The API then uses the ordinary path.
pub async fn run<R, W>(input: R, mut output: W) -> std::io::Result<()>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let mut lines = BufReader::new(input).lines();
    let Some(first) = next(&mut lines).await? else {
        return Ok(());
    };
    let Input::Open { setup } = first else {
        return Err(broken("the call was not opened"));
    };
    let (sender, mut outgoing) = mpsc::unbounded_channel::<String>();
    let mut writer = tokio::spawn(async move {
        while let Some(mut line) = outgoing.recv().await {
            line.push('\n');
            output.write_all(line.as_bytes()).await?;
            output.flush().await?;
        }
        Ok::<(), std::io::Error>(())
    });
    let (events, mut inbox) = mpsc::unbounded_channel();
    let mut call = Call::open(*setup, Host::new(sender), events)?;
    let mut ending: Option<Instant> = None;
    loop {
        if ending.is_some() && call.running.is_empty() {
            return Ok(());
        }
        tokio::select! {
            message = next(&mut lines) => match message? {
                None => return Ok(()),
                Some(Input::Hangup) => {
                    call.hang_up();
                    ending = Some(Instant::now() + AFTER_CALL);
                }
                Some(message) => call.message(message, ending.is_some())?,
            },
            Some(event) = inbox.recv() => call.event(event),
            Some(_) = call.running.join_next(), if !call.running.is_empty() => {
                // Closed turns stay listed, so late words cannot start them again.
            }
            () = sleep_until(ending.unwrap_or_else(Instant::now)), if ending.is_some() => return Ok(()),
            written = &mut writer => return written.unwrap_or_else(|_| Err(broken("the output ended"))),
        }
    }
}

impl Call {
    fn open(
        setup: Setup,
        host: Host,
        events: mpsc::UnboundedSender<Event>,
    ) -> std::io::Result<Self> {
        let routes = connect(&setup.models, setup.typed);
        let prompt =
            Prompt::new(setup.prompt, setup.typed).ok_or_else(|| broken("missing instructions"))?;
        let context = prompt
            .context(&setup.category, &setup.language, None)
            .filter(|_| !routes.is_empty())
            .ok_or_else(|| broken("no usable model or Mate"))?;
        let client = session::client().map_err(|_| broken("no secure connection"))?;
        let (requests, session) = mpsc::unbounded_channel();
        // The receiver lives in the session task started below.
        // A typed question is asked at once; warming up would only come in its way.
        let _ = requests.send(Request::Open {
            routes,
            context,
            warm: !setup.typed,
        });
        tokio::spawn(session::serve(client, session, events));
        Ok(Self {
            shared: Arc::new(Shared {
                host: host.clone(),
                prompt,
                chat: setup.chat,
                typed: setup.typed,
                models: setup.models,
                session: requests,
                voice: Mutex::new((setup.category, setup.language)),
                usable: Mutex::default(),
            }),
            host,
            turns: Vec::new(),
            running: JoinSet::new(),
        })
    }

    fn give(&self, id: &str, step: Step) -> bool {
        self.turns
            .iter()
            .find(|(turn, inbox)| turn == id && !inbox.is_closed())
            .is_some_and(|(_, inbox)| inbox.send(step).is_ok())
    }

    /// Give words to their turn and start it with its first ones.
    fn words(&mut self, id: String, step: Step) {
        if !self.turns.iter().any(|(turn, _)| *turn == id) {
            if self.turns.len() >= MAX_TURNS {
                let (_, oldest) = self.turns.remove(0);
                let _ = oldest.send(Step::Drop);
            }
            let (inbox, steps) = mpsc::unbounded_channel();
            self.running.spawn(Turn::run(
                id.clone(),
                self.shared.clone(),
                inbox.clone(),
                steps,
            ));
            self.turns.push((id.clone(), inbox));
        }
        self.give(&id, step);
    }

    fn message(&mut self, message: Input, ending: bool) -> std::io::Result<()> {
        match message {
            Input::Reply { id, value } => self.host.reply(id, value),
            Input::Saved { turn, ok } => {
                self.give(&turn, Step::Saved(ok));
            }
            Input::Admitted { turn, admission } => {
                if ending || !self.give(&turn, Step::Admitted(admission)) {
                    self.host.verdict(&turn, false);
                }
            }
            Input::Drop { turn } => {
                self.give(&turn, Step::Drop);
            }
            Input::Heard { .. } | Input::Finished { .. } if ending => {}
            Input::Heard { turn, text, quiet } => self.words(turn, Step::Heard(text, quiet)),
            Input::Finished { turn, text } => self.words(turn, Step::Finished(text)),
            Input::Open { .. } | Input::Hangup => return Err(broken("the call is already open")),
        }
        Ok(())
    }

    fn event(&self, event: Event) {
        let turn = match &event {
            Event::Route { route, usable } => {
                if *usable {
                    self.shared
                        .usable
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .push(route.clone());
                }
                return;
            }
            Event::Speculated { turn }
            | Event::Selected { turn, .. }
            | Event::Delta { turn, .. }
            | Event::Done { turn, .. }
            | Event::Handoff { turn }
            | Event::Failed { turn, .. } => turn.trim_end_matches('+').to_owned(),
        };
        self.give(&turn, Step::Model(event));
    }

    fn hang_up(&self) {
        for (_, turn) in &self.turns {
            // A turn that is already being spoken ignores this.
            let _ = turn.send(Step::Drop);
        }
    }
}
