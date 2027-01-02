//! Asks the API to run its own functions and waits for their answers.
//!
//! Credit, permission, safety, encryption and playback rules have exactly one
//! implementation, and it is on the other side of this module.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde_json::Value;
use tokio::sync::{mpsc, oneshot};

use crate::wire::Output;

#[derive(Default)]
struct Waiting {
    next: u64,
    replies: HashMap<u64, oneshot::Sender<Value>>,
}

/// Handle to the API, shared by all turns of the call.
#[derive(Clone)]
pub(crate) struct Host {
    lines: mpsc::UnboundedSender<String>,
    waiting: Arc<Mutex<Waiting>>,
}

impl Host {
    pub(crate) fn new(lines: mpsc::UnboundedSender<String>) -> Self {
        Self {
            lines,
            waiting: Arc::default(),
        }
    }

    fn send(&self, output: &Output<'_>) {
        // Every field is a string, a number or JSON already, so this cannot fail.
        if let Ok(line) = serde_json::to_string(output) {
            // The writer is gone only when the call has ended.
            let _ = self.lines.send(line);
        }
    }

    /// Run one function of the API. `Null` means that it failed or refused.
    pub(crate) async fn call(&self, name: &str, turn: &str, args: Value) -> Value {
        let (reply, answer) = oneshot::channel();
        let id = {
            // Nothing can panic while holding this lock.
            let mut waiting = self.waiting.lock().unwrap_or_else(PoisonError::into_inner);
            waiting.next += 1;
            let id = waiting.next;
            waiting.replies.insert(id, reply);
            id
        };
        self.send(&Output::Call {
            id,
            name,
            turn,
            args,
        });
        answer.await.unwrap_or(Value::Null)
    }

    /// Like [`Host::call`] for functions that only say yes or no.
    pub(crate) async fn allows(&self, name: &str, turn: &str, args: Value) -> bool {
        self.call(name, turn, args).await == Value::Bool(true)
    }

    /// Deliver the API's answer to whoever asked.
    pub(crate) fn reply(&self, id: u64, value: Value) {
        let asked = self
            .waiting
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .replies
            .remove(&id);
        if let Some(asked) = asked {
            // The turn may have been dropped meanwhile.
            let _ = asked.send(value);
        }
    }

    pub(crate) fn mark(&self, turn: &str, name: &str) {
        self.mark_past(turn, name, Duration::ZERO);
    }

    /// Mark a moment that lies `ago` in the past.
    pub(crate) fn mark_past(&self, turn: &str, name: &str, ago: Duration) {
        let ago = u64::try_from(ago.as_millis()).unwrap_or(u64::MAX);
        self.send(&Output::Mark { turn, name, ago });
    }

    pub(crate) fn verdict(&self, turn: &str, spoken: bool) {
        self.send(&Output::Verdict { turn, spoken });
    }
}
