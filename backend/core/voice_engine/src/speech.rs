//! Speaks one approved answer and hands its text over for saving.
//!
//! The API's worker stays the owner of the message: it stores, bills and
//! publishes the same text. The first sealed copy also claims the turn and fails
//! once the worker has begun, so exactly one side owns the answer before the
//! first word is heard. Every clause passes the safety check before it is heard
//! or handed over; a refused one leaves the rest of the answer to the worker.

use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::watch;
use tokio::time::{Instant, sleep, sleep_until, timeout_at};

use crate::clauses::last_cut;
use crate::host::Host;

/// Longest age of the worker's copy while the answer grows.
const SNAPSHOT: Duration = Duration::from_millis(400);
/// Shortest time between two checks of an answer that is only read.
const READING: Duration = Duration::from_millis(250);
const FINAL_ATTEMPTS: u32 = 3;

/// The answer so far. `text` only ever grows.
#[derive(Clone, Default)]
pub(crate) struct Progress {
    pub(crate) text: String,
    /// `text` is whole. The model may still write the data of the picture.
    pub(crate) complete: bool,
    pub(crate) end: Option<End>,
}

/// How an answer ended.
#[derive(Clone)]
pub(crate) enum End {
    Done {
        model: String,
        usage: Value,
        suggestion: Option<String>,
        /// Data of the picture, not checked yet.
        picture: Option<Value>,
    },
    /// The text only says what is being started; the worker gives the answer.
    Handed,
    /// The worker continues with the ordinary answer.
    Broken,
}

/// Ends the paragraph, so the voice does not wait for more of the sentence.
fn paragraph(text: &str) -> String {
    format!("{text}\n\n")
}

/// One approved answer.
pub(crate) struct Speech {
    pub(crate) host: Host,
    pub(crate) turn: String,
    pub(crate) utterance: String,
    /// Mate, language and version of the turn for the API's playback.
    pub(crate) track: Value,
    /// Model named until the provider confirms the real one.
    pub(crate) model: String,
    /// The answer is only read: it needs no playback and is never voiced.
    pub(crate) typed: bool,
    pub(crate) progress: watch::Receiver<Progress>,
}

impl Speech {
    async fn record(
        &self,
        first: bool,
        state: &str,
        model: &str,
        text: &str,
        rest: (&Value, Option<&str>),
    ) -> bool {
        let answer = json!({"state": state, "usage": rest.0, "suggestion": rest.1});
        self.host
            .allows(
                "record",
                &self.turn,
                json!({"utterance": self.utterance, "text": text, "model": model, "first": first, "answer": answer}),
            )
            .await
    }

    /// Whether everything up to here may be heard. A check that gave no answer is
    /// repeated once; without an approval nothing more is spoken.
    async fn safe(&self, text: &str) -> bool {
        for _ in 0..2 {
            let args = json!({"utterance": self.utterance, "text": text});
            match self.host.call("safe", &self.turn, args).await {
                Value::Null => {}
                allowed => return allowed == Value::Bool(true),
            }
        }
        false
    }

    async fn speak(&self, text: &str, done: bool) -> bool {
        self.host
            .allows("speak", &self.turn, json!({"text": text, "done": done}))
            .await
    }

    /// Pass credit, permission and ownership, then release the checked words.
    ///
    /// The order is fixed: a paid, permitted track, the sealed copy that claims
    /// the turn, and only then sound.
    pub(crate) async fn begin(&self, first: &str) -> bool {
        let mut track = self.track.clone();
        track["text"] = json!(first);
        // The worker checks permission and credit of a typed question before it shows the copy below.
        if !self.typed && !self.host.allows("track", &self.turn, track).await {
            self.host.mark(&self.turn, "voice_direct_track_unavailable");
            return false;
        }
        if !self
            .record(true, "pending", &self.model, first, (&Value::Null, None))
            .await
        {
            self.host.mark(&self.turn, "voice_direct_worker_was_first");
            return false;
        }
        true
    }

    /// Follow the answer until it ends and its final copy is recorded.
    pub(crate) async fn follow(mut self, first: String) {
        let mut audible = !self.typed && self.speak(&first, false).await;
        self.host.mark(&self.turn, "voice_direct_answer_enqueued");
        // Everything up to `approved` passed the check; `written` is in the worker's copy.
        let (mut approved, mut written) = (first.len(), first.len());
        let mut write_at = Instant::now() + SNAPSHOT;
        let mut closed = false;
        let mut check_at = Instant::now();
        let last = loop {
            if self.typed {
                // Nobody waits for the sound of each clause: one check covers what came meanwhile.
                sleep_until(check_at).await;
            }
            let now = self.progress.borrow_and_update().clone();
            let ended = match now.end {
                Some(End::Done { .. } | End::Handed) => true,
                Some(End::Broken) => false,
                None => now.complete,
            };
            let next = if ended {
                Some(now.text.len()).filter(|end| *end > approved)
            } else if now.end.is_some() {
                None
            } else {
                last_cut(&now.text, approved)
            };
            if let Some(next) = next {
                check_at = Instant::now() + READING;
                let blank = now.text[approved..next].trim().is_empty();
                if !blank && !self.safe(&now.text[..next]).await {
                    self.host.mark(&self.turn, "voice_direct_clause_withheld");
                    break Progress {
                        text: now.text[..approved].to_owned(),
                        end: Some(End::Broken),
                        ..now
                    };
                }
                approved = next;
                if audible && !ended {
                    // Refused playback was interrupted: the text goes on in silence.
                    audible = self.speak(&now.text[..next], false).await;
                }
            }
            match now.end {
                Some(End::Done { .. }) if audible => {
                    let text = if closed {
                        paragraph(&now.text)
                    } else {
                        now.text.clone()
                    };
                    self.speak(&text, true).await;
                }
                // The voice says the last words now and never waits for the picture.
                None if now.complete && !closed => {
                    closed = true;
                    audible = audible && self.speak(&paragraph(&now.text), false).await;
                }
                Some(End::Handed) if audible => {
                    // The worker's answer follows as a paragraph of its own.
                    self.speak(&paragraph(&now.text), false).await;
                }
                _ => {}
            }
            if now.end.is_some() {
                // A broken answer keeps only what was approved.
                let text = now.text[..approved].to_owned();
                break Progress { text, ..now };
            }
            if approved > written && Instant::now() >= write_at {
                written = approved;
                write_at = Instant::now() + SNAPSHOT;
                // A failed copy is replaced by the next one.
                self.record(
                    false,
                    "pending",
                    &self.model,
                    &now.text[..approved],
                    (&Value::Null, None),
                )
                .await;
            }
            let more = self.progress.changed();
            let gone = if approved > written {
                timeout_at(write_at, more)
                    .await
                    .is_ok_and(|more| more.is_err())
            } else {
                more.await.is_err()
            };
            if gone {
                let text = now.text[..approved].to_owned();
                break Progress {
                    text,
                    end: None,
                    ..now
                };
            }
        };
        self.complete(last).await;
    }

    /// Hand the picture's data over before the final copy, which makes the device ask for it. What it shows
    /// passes the same check as the answer. Without it the picture is made in a call of its own. Every word
    /// was released before this.
    async fn hand_picture(&self, text: &str, data: &Value) {
        if self.safe(&format!("{text}\n\n{data}")).await
            && self
                .host
                .allows("picture", &self.turn, json!({"data": data}))
                .await
        {
            self.host.mark(&self.turn, "voice_direct_picture_written");
        }
    }

    async fn complete(&self, last: Progress) {
        if let Some(End::Done {
            picture: Some(data),
            ..
        }) = &last.end
        {
            self.hand_picture(&last.text, data).await;
        }
        let (state, model, usage, suggestion) = match &last.end {
            Some(End::Done {
                model,
                usage,
                suggestion,
                ..
            }) => ("done", model.as_str(), usage, suggestion.as_deref()),
            Some(End::Handed) => ("handed", self.model.as_str(), &Value::Null, None),
            Some(End::Broken) | None => ("aborted", self.model.as_str(), &Value::Null, None),
        };
        self.host
            .mark(&self.turn, &format!("voice_direct_answer_{state}"));
        for attempt in 1..=FINAL_ATTEMPTS {
            if self
                .record(false, state, model, &last.text, (usage, suggestion))
                .await
            {
                return;
            }
            sleep(Duration::from_millis(100) * attempt).await;
        }
        // Without a final copy the worker continues by itself after a pause.
        self.host.mark(&self.turn, "voice_direct_answer_unrecorded");
    }
}
