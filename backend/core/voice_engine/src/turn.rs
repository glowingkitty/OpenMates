//! One spoken question from its first words to its answer.
//!
//! Each turn is one task with its own inbox, so nothing of one question can
//! reach another. Preparation starts with the first words and stays silent.
//! Words are released only when all of these hold, whatever order they arrive
//! in: the turn was admitted in the call's own chat with exactly these words,
//! the API's decision permits a prepared answer, the conversation is unchanged,
//! the answer was written for the decided Mate and language, and its first
//! clause passed the safety check. Credit and the claiming sealed copy follow
//! in `speech`. Every other outcome leaves the turn to the ordinary path.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;
use tokio::time::sleep;

use crate::clauses::{first_cut, private_shape, speakable};
use crate::decision::{Decision, questions};
use crate::history::History;
use crate::host::Host;
use crate::prompt::Prompt;
use crate::protocol::{Event, Request};
use crate::routes::report;
use crate::speech::{End, Progress, Speech};
use crate::suggestion::Suggestion;
use crate::wire::{Admission, Model};
use crate::words::spoken_words;

/// The ordinary path takes over when the decision takes longer than this.
const DECISION: Duration = Duration::from_secs(1);
/// After the decision the short opening waits this long for checked words.
const FIRST_WORDS: Duration = Duration::from_millis(900);
/// A sentence sorted into another chat is never admitted here; its prepared
/// answer is thrown away after this time.
const ADMISSION: Duration = Duration::from_secs(10);
/// Early guesses of the Mate and language per turn, and the words they need.
const MAX_GUESSES: usize = 4;
const MIN_GUESS_WORDS: usize = 3;
/// More guesses after a confirmed pause: the last words can change the Mate.
const QUIET_GUESSES: usize = 2;

/// What all turns of the call share.
pub(crate) struct Shared {
    pub(crate) host: Host,
    pub(crate) prompt: Prompt,
    pub(crate) chat: String,
    pub(crate) models: Vec<Model>,
    pub(crate) session: mpsc::UnboundedSender<Request>,
    /// Mate category and language of the latest answer.
    pub(crate) voice: Mutex<(String, String)>,
    /// Models that answered their warm-up request.
    pub(crate) usable: Mutex<Vec<String>>,
}

/// Input of one turn.
pub(crate) enum Step {
    /// Unfinished words, and whether the microphone confirmed a pause.
    Heard(String, bool),
    Finished(String),
    Admitted(Box<Admission>),
    Saved(bool),
    /// Forget the turn unless it is already being spoken.
    Drop,
    /// Event of the model session.
    Model(Event),
    History(Option<History>),
    Guessed(Option<Decision>),
    Decided(Option<Decision>),
    /// The conversation is still the one the answer was written for.
    Unchanged(bool),
    /// Safety verdict about the first words of the named answer.
    Safe(String, Option<String>),
    Begun(Option<String>),
    /// A time limit passed; false is the one for the decision.
    Late(bool),
    /// The time for the admission is over.
    Unplaced,
}

/// First words of the answer.
enum First {
    Waiting,
    Checking,
    Allowed(String),
}

/// How far the turn is.
#[derive(PartialEq, Eq)]
enum Stage {
    Preparing,
    Beginning,
    Speaking,
    Over,
}

pub(crate) struct Turn {
    id: String,
    shared: Arc<Shared>,
    inbox: mpsc::UnboundedSender<Step>,
    stage: Stage,
    text: String,
    quiet: bool,
    finished: bool,
    history: Option<History>,
    reloaded: bool,
    voice: (String, String),
    context_sent: bool,
    guessing: bool,
    guesses: usize,
    /// Words of the latest guess, which need no second one.
    guessed_words: String,
    /// Name of the answer in the model session; a new Mate needs a new one.
    answer_id: String,
    asked: bool,
    filter: Suggestion,
    progress: watch::Sender<Progress>,
    first: First,
    admission: Option<Box<Admission>>,
    decision: Option<Decision>,
    unchanged: bool,
    speaking: Option<JoinHandle<()>>,
}

impl Turn {
    /// Follow one question until it is answered or left to the ordinary path.
    pub(crate) async fn run(
        id: String,
        shared: Arc<Shared>,
        inbox: mpsc::UnboundedSender<Step>,
        mut steps: mpsc::UnboundedReceiver<Step>,
    ) {
        let voice = shared
            .voice
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        let mut turn = Self {
            answer_id: id.clone(),
            id,
            shared,
            inbox,
            stage: Stage::Preparing,
            text: String::new(),
            quiet: false,
            finished: false,
            history: None,
            reloaded: false,
            voice,
            context_sent: false,
            guessing: false,
            guesses: 0,
            guessed_words: String::new(),
            asked: false,
            filter: Suggestion::default(),
            progress: watch::Sender::default(),
            first: First::Waiting,
            admission: None,
            decision: None,
            unchanged: false,
            speaking: None,
        };
        turn.load_history();
        while turn.stage != Stage::Over {
            let Some(step) = steps.recv().await else {
                break;
            };
            turn.step(step);
        }
        if let Some(speaking) = turn.speaking.take() {
            // The final copy is still on its way to the worker. A panic there
            // leaves the turn to the worker, which continues after a pause.
            let _ = speaking.await;
        }
    }

    fn mark(&self, name: &str) {
        self.shared.host.mark(&self.id, name);
    }

    /// Run `work` beside the turn; its result comes back as a step.
    fn beside(&self, work: impl Future<Output = Step> + Send + 'static) {
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            // The turn may be over; its late results are not needed.
            let _ = inbox.send(work.await);
        });
    }

    /// Ask the API and turn its answer into a step.
    fn ask(
        &self,
        name: &'static str,
        args: Value,
        read: impl FnOnce(Value) -> Step + Send + 'static,
    ) {
        let (host, id) = (self.shared.host.clone(), self.id.clone());
        self.beside(async move { read(host.call(name, &id, args).await) });
    }

    fn request(&self, request: Request) {
        // The session ends only together with the call.
        let _ = self.shared.session.send(request);
    }

    fn load_history(&self) {
        self.ask("history", Value::Null, |value| {
            Step::History(History::accept(value))
        });
    }

    /// Leave the turn to the ordinary path.
    fn leave(&mut self, reason: &str) {
        self.mark(reason);
        self.shared.host.verdict(&self.id, false);
        self.request(Request::Cancel {
            turn: self.answer_id.clone(),
        });
        self.stage = Stage::Over;
    }

    fn step(&mut self, step: Step) {
        match step {
            Step::Model(event) => self.model(event),
            Step::Saved(false) => self.unsaved(),
            Step::Begun(begun) => self.begun(begun),
            _ if self.stage != Stage::Preparing => {}
            Step::Heard(text, quiet) => self.heard(text, quiet),
            Step::Finished(text) => self.finish(text),
            Step::History(history) => self.loaded(history),
            Step::Guessed(guess) => self.guessed(guess),
            Step::Admitted(admission) => self.admitted(admission),
            Step::Decided(decision) => self.decided(decision),
            Step::Unchanged(unchanged) => {
                if !unchanged {
                    return self.leave("voice_direct_history_changed");
                }
                self.unchanged = true;
                self.release();
            }
            Step::Safe(answer, text) => self.checked(&answer, text),
            Step::Late(decided) if decided || self.decision.is_none() => {
                self.leave("voice_direct_too_late");
            }
            Step::Drop => self.leave("voice_direct_dropped"),
            Step::Unplaced if self.admission.is_none() => {
                self.leave("voice_direct_never_admitted");
            }
            Step::Late(_) | Step::Saved(true) | Step::Unplaced => {}
        }
    }

    fn heard(&mut self, text: String, quiet: bool) {
        if private_shape(&text) {
            return self.leave("voice_direct_private_shape");
        }
        if self.finished || spoken_words(&text).is_empty() {
            return;
        }
        self.text = text;
        self.quiet = quiet;
        self.prepare();
    }

    fn finish(&mut self, text: String) {
        if private_shape(&text) {
            return self.leave("voice_direct_private_shape");
        }
        self.text = text;
        self.finished = true;
        self.beside(async {
            sleep(ADMISSION).await;
            Step::Unplaced
        });
        if self.history.is_some() {
            self.prepare();
            // Usually known before the browser's admission arrives.
            self.decide_early();
        }
    }

    fn loaded(&mut self, history: Option<History>) {
        self.history = history;
        if self.history.is_some() {
            self.prepare();
            if self.decision.is_some() {
                self.compare_history();
            } else if self.finished {
                self.decide_early();
            }
        } else if self.reloaded {
            self.leave("voice_direct_history_incomplete");
        } else {
            // The previous answer may be saved only while the user speaks.
            self.reloaded = true;
            self.load_history();
        }
    }

    /// Hand the current words to the models. Nothing of it can be heard yet.
    fn prepare(&mut self) {
        if self.history.is_none() || self.text.is_empty() {
            return;
        }
        if !self.context_sent && !self.send_context() {
            return self.leave("voice_direct_unknown_mate");
        }
        let (turn, text) = (self.answer_id.clone(), self.text.clone());
        if self.finished {
            if !self.asked {
                self.asked = true;
                self.request(Request::Final { turn, text });
            }
            return;
        }
        let quiet = self.quiet;
        self.request(Request::Partial { turn, text, quiet });
        let guesses = MAX_GUESSES + if quiet { QUIET_GUESSES } else { 0 };
        if !self.guessing
            && self.guesses < guesses
            && self.guessed_words != self.text
            && spoken_words(&self.text).len() >= MIN_GUESS_WORDS
        {
            self.guessing = true;
            self.guesses += 1;
            self.guessed_words.clone_from(&self.text);
            self.decide_early();
        }
    }

    fn send_context(&mut self) -> bool {
        let (category, language) = &self.voice;
        let context = self
            .shared
            .prompt
            .context(category, language, self.history.as_ref());
        let Some(context) = context else { return false };
        self.request(Request::Context {
            turn: self.answer_id.clone(),
            context,
        });
        self.context_sent = true;
        true
    }

    /// Learn the Mate and language early, so the prepared answer has the right
    /// voice. The API reuses the result when the admitted turn is identical.
    fn decide_early(&self) {
        let Some(history) = &self.history else { return };
        let args = json!({
            "utterance": self.text, "history": history.decision_rows(&self.text),
            "previous_category": history.category, "wellbeing_scores": null, "extra": questions(),
        });
        self.ask("decide", args, |value| {
            Step::Guessed(serde_json::from_value(value).ok())
        });
    }

    fn guessed(&mut self, guess: Option<Decision>) {
        self.guessing = false;
        let Some(guess) = guess else { return };
        // The admitted turn has its own decision, which replaces this guess.
        if self.decision.is_none() && self.revoice(&guess) {
            self.mark("voice_direct_mate_prepared");
        }
        // Words that came meanwhile may be the last ones and need their own guess.
        if self.quiet && !self.finished && self.decision.is_none() {
            self.prepare();
        }
    }

    /// Write the answer for another Mate or language; true when that is new.
    fn revoice(&mut self, decision: &Decision) -> bool {
        let voice = (decision.category.clone(), decision.language.clone());
        if voice == self.voice {
            return false;
        }
        self.voice = voice;
        self.context_sent = false;
        if self.asked {
            self.request(Request::Cancel {
                turn: self.answer_id.clone(),
            });
            self.answer_id.push('+');
            self.asked = false;
            self.first = First::Waiting;
            self.filter = Suggestion::default();
            self.progress = watch::Sender::default();
        }
        self.prepare();
        true
    }

    fn admitted(&mut self, admission: Box<Admission>) {
        // A sentence sorted into another chat is answered there, never here.
        if admission.chat != self.shared.chat {
            return self.leave("voice_direct_other_chat");
        }
        if admission.special || !self.finished || admission.utterance != self.text {
            return self.leave("voice_direct_not_eligible");
        }
        let args = json!({
            "utterance": admission.utterance, "history": admission.history,
            "previous_category": admission.previous_category,
            "wellbeing_scores": admission.wellbeing_scores, "extra": questions(),
        });
        self.admission = Some(admission);
        self.ask("decide", args, |value| {
            Step::Decided(serde_json::from_value(value).ok())
        });
        self.beside(async {
            sleep(DECISION).await;
            Step::Late(false)
        });
    }

    fn decided(&mut self, decision: Option<Decision>) {
        let Some(decision) = decision.filter(Decision::permits) else {
            return self.leave("voice_direct_not_permitted");
        };
        self.mark("voice_direct_decided");
        if self.revoice(&decision) {
            self.mark("voice_direct_context_replaced");
        }
        if self.stage != Stage::Preparing {
            return;
        }
        *self
            .shared
            .voice
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = self.voice.clone();
        self.decision = Some(decision);
        self.beside(async {
            sleep(FIRST_WORDS).await;
            Step::Late(true)
        });
        self.compare_history();
        self.release();
    }

    fn compare_history(&mut self) {
        // Still loading: `loaded` compares it, within the time for the first words.
        let Some(history) = self.history.take() else {
            return;
        };
        let turn = self.id.clone();
        // The context is already with the models; only the identities matter now.
        self.ask("message_ids", Value::Null, move |stored| {
            Step::Unchanged(history.unchanged(&stored, &turn))
        });
    }

    fn model(&mut self, event: Event) {
        let end = match event {
            Event::Route { .. } => return,
            Event::Speculated { .. } => return self.mark("voice_direct_speculated"),
            Event::Selected { turn, early } if turn == self.answer_id => {
                return self.mark(if early {
                    "voice_direct_early_reused"
                } else {
                    "voice_direct_selected"
                });
            }
            Event::Delta { turn, text } if turn == self.answer_id => {
                let visible = self.filter.push(&text);
                self.progress.send_modify(|now| now.text.push_str(&visible));
                return self.check_first();
            }
            Event::Done { turn, route, usage } if turn == self.answer_id => {
                let (rest, suggestion) = self.filter.finish();
                self.progress.send_modify(|now| now.text.push_str(&rest));
                match self.shared.models.iter().find(|model| model.id == route) {
                    Some(model) => End::Done {
                        usage: report(model, &usage),
                        model: route,
                        suggestion,
                    },
                    None => End::Broken,
                }
            }
            Event::Handoff { turn } | Event::Failed { turn, .. } if turn == self.answer_id => {
                End::Broken
            }
            // A replaced answer of this turn.
            _ => return,
        };
        let broken = matches!(end, End::Broken);
        self.progress.send_modify(|now| now.end = Some(end));
        match self.stage {
            Stage::Preparing if broken => self.leave("voice_direct_handed_over"),
            Stage::Preparing => self.check_first(),
            // The speech reads the end itself and records the final copy.
            Stage::Speaking => self.stage = Stage::Over,
            Stage::Beginning | Stage::Over => {}
        }
    }

    /// Have the first clause checked as soon as it exists.
    fn check_first(&mut self) {
        if self.stage != Stage::Preparing || !matches!(self.first, First::Waiting) {
            return;
        }
        let first = {
            let now = self.progress.borrow();
            match first_cut(&now.text) {
                Some(end) => now.text[..end].to_owned(),
                None if now.end.is_some() && speakable(&now.text) => now.text.clone(),
                None => return,
            }
        };
        self.mark("voice_direct_first_clause");
        self.first = First::Checking;
        let (answer, args) = (
            self.answer_id.clone(),
            json!({"utterance": self.text, "text": first}),
        );
        self.ask("safe", args, move |allowed| {
            Step::Safe(answer, (allowed == Value::Bool(true)).then_some(first))
        });
    }

    fn checked(&mut self, answer: &str, text: Option<String>) {
        if answer != self.answer_id {
            return;
        }
        let Some(text) = text else {
            return self.leave("voice_direct_first_clause_withheld");
        };
        self.mark("voice_direct_first_clause_allowed");
        self.first = First::Allowed(text);
        self.release();
    }

    /// Begin to speak once every condition of the module description holds.
    fn release(&mut self) {
        let (Some(admission), Some(decision), true) =
            (&self.admission, &self.decision, self.unchanged)
        else {
            return;
        };
        let First::Allowed(first) = &self.first else {
            return;
        };
        let usable = self
            .shared
            .usable
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let model = self
            .shared
            .models
            .iter()
            .find(|model| usable.contains(&model.id))
            .or(self.shared.models.first())
            .map_or_else(String::new, |model| model.id.clone());
        drop(usable);
        let speech = Speech {
            host: self.shared.host.clone(),
            turn: self.id.clone(),
            utterance: admission.utterance.clone(),
            track: json!({"mate_id": decision.mate_id, "language": decision.language,
                          "source_version": admission.source_version}),
            model,
            progress: self.progress.subscribe(),
        };
        let first = first.clone();
        self.stage = Stage::Beginning;
        let inbox = self.inbox.clone();
        self.speaking = Some(tokio::spawn(async move {
            let begun = speech.begin(&first).await;
            // The turn waits for this step, so its inbox is still open.
            let _ = inbox.send(Step::Begun(begun.then(|| first.clone())));
            if begun {
                speech.follow(first).await;
            }
        }));
    }

    fn begun(&mut self, begun: Option<String>) {
        if begun.is_none() {
            return self.leave("voice_direct_not_begun");
        }
        self.shared.host.verdict(&self.id, true);
        let ended = self.progress.borrow().end.is_some();
        self.stage = if ended { Stage::Over } else { Stage::Speaking };
    }

    /// The question could not be stored: its answer must not go on either.
    fn unsaved(&mut self) {
        self.request(Request::Cancel {
            turn: self.answer_id.clone(),
        });
        match self.stage {
            Stage::Preparing => self.leave("voice_direct_unsaved"),
            Stage::Beginning | Stage::Speaking => {
                self.mark("voice_direct_unsaved");
                self.progress.send_modify(|now| now.end = Some(End::Broken));
                if self.stage == Stage::Speaking {
                    self.stage = Stage::Over;
                }
            }
            Stage::Over => {}
        }
    }
}
