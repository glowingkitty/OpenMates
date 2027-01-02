//! Asks an agent program whether someone is signed in to it, with the program's
//! own status command. Only that yes or no is taken out of the answer: account,
//! organisation and plan are never read, kept or passed on, and the files of the
//! sign-in are never touched. Anything but a clear answer counts as unknown.
//! spec: specifications/features/projects `projects.local-agents.sign-in`.

use super::program::Program;
use serde::Deserialize;
use std::io::Read;
use std::process::Stdio;
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::time::{Duration, Instant};

/// How long an answer counts as current.
const KNOWN_FOR: Duration = Duration::from_secs(60);
/// Longest wait for the program; a later answer serves the next question.
const LONGEST_WAIT: Duration = Duration::from_secs(3);
/// After this time the status command is ended.
const LIMIT: Duration = Duration::from_secs(20);
const LOOK_EVERY: Duration = Duration::from_millis(50);
/// A status is a few lines; more than a pipe holds is not one.
const MAX_BYTES: u64 = 64 * 1024;

/// The only part of the status that is read.
#[derive(Deserialize)]
struct Status {
    #[serde(rename = "loggedIn")]
    signed_in: bool,
}

/// The last answer and a question that is still open.
#[derive(Default)]
pub(super) struct SignInCheck {
    known: Option<(Instant, Option<bool>)>,
    open: Option<Receiver<Option<bool>>>,
}

impl SignInCheck {
    /// What the program reports now; `None` when it reports nothing usable.
    pub(super) fn signed_in(&mut self, program: &Program) -> Option<bool> {
        if let Some((at, known)) = self.known
            && at.elapsed() < KNOWN_FOR
        {
            return known;
        }
        let open = self.open.take().unwrap_or_else(|| ask(program.clone()));
        match open.recv_timeout(LONGEST_WAIT) {
            Ok(answer) => {
                self.known = Some((Instant::now(), answer));
                answer
            }
            Err(RecvTimeoutError::Timeout) => {
                self.open = Some(open);
                None
            }
            Err(RecvTimeoutError::Disconnected) => None,
        }
    }
}

fn ask(program: Program) -> Receiver<Option<bool>> {
    let (answer, open) = channel();
    std::thread::spawn(move || {
        // Nobody listens any more when the host has ended.
        let _ = answer.send(report(&program));
    });
    open
}

/// Run the status command. `--json` makes a version without it refuse instead of
/// taking the words as a message.
fn report(program: &Program) -> Option<bool> {
    let arguments = ["auth", "status", "--json"].map(Into::into).to_vec();
    let mut child = program
        .command(arguments, &std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let by = Instant::now() + LIMIT;
    while let Ok(None) = child.try_wait() {
        if Instant::now() >= by {
            // Both fail only when it has just ended by itself.
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(LOOK_EVERY);
    }
    let mut text = Vec::new();
    child
        .stdout
        .take()?
        .take(MAX_BYTES)
        .read_to_end(&mut text)
        .ok()?;
    serde_json::from_slice::<Status>(&text)
        .ok()
        .map(|status| status.signed_in)
}
